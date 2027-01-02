import type { Command, Program } from "./native.ts";
import { objectPath } from "./rna.ts";

const constructionPatterns = [
  /^data\.(objects|lights|materials|cameras)\.new$/,
  /^data\.images\.load$/,
  /^scene\.collection\.objects\.link$/,
  /^.+\.(nodes\.(new|clear)|links\.new|modifiers\.new|attributes\.new|materials\.append)$/,
];

function isConstructionCall(call: string) {
  return constructionPatterns.some((pattern) => pattern.test(call));
}

// Only replay construction when its inputs are identical. A read, a key,
// live simulation or an unknown operator must see a clean Blender Main.
export function recordable(c: Command) {
  if (c.update || (c.bulk && c.values)) return true;
  if (c.set) return !/^(active|context|layer)(\.|$)/.test(String(c.set));
  if (c.op === "wm.alembic_import") {
    const a = c.args as Record<string, unknown>;
    return (
      !c.as && a?.as_background_job === false && a.set_frame_range === false
    );
  }
  return typeof c.call === "string" && isConstructionCall(c.call);
}

// Metadata belongs to one compiled frame and never crosses the wire.
export type SequenceFrame = {
  rig?: Program;
  direction?: Program;
  // Compiler commands form a stable prefix. Rebinding a pose replaces
  // the command at its index, and callbacks and finish writes only append.
  owners: readonly (string | undefined)[];
  directedFields: ReadonlySet<number>;
  file: string;
  bytes: Blob;
};
type State = {
  index: number;
  command: Command;
  signature: string;
  directed?: boolean;
  data?: string;
  // Hash of everything after the float32 XYZ positions.
  tail?: string;
};
export type Snapshot = Map<string, State[]>;

const cachePrefix = "\0cache:";

function digest(bytes: Uint8Array) {
  return Bun.SHA256.hash(bytes, "hex");
}

// A retained compiler template reuses an immutable Blob. Never copy or hash
// its vertex and topology payloads twice. A newly packed frame has a new Blob.
type PayloadDigests = Map<string, Pick<State, "data" | "tail">>;
const binaryDigests = new WeakMap<Blob, PayloadDigests>();

export async function snapshot(
  commands: Command[],
  frame?: SequenceFrame,
): Promise<Snapshot> {
  const binary = frame?.bytes;
  let hashes = binary && binaryDigests.get(binary);
  let bytes: Uint8Array | undefined;
  let end = binary?.size ?? 0;
  const states = new Array<State>(commands.length);
  for (let i = commands.length - 1; i >= 0; i--) {
    const command = commands[i]!;
    const { file, offset, ...rest } = command;
    if (binary?.size && file === frame?.file && typeof offset === "number") {
      if (!hashes) {
        hashes = new Map();
        binaryDigests.set(binary, hashes);
      }
      const positions =
        command.mesh && command.faces !== undefined
          ? Number(command.vertices) * 12
          : 0;
      const key = offset + ":" + end + ":" + positions;
      let entry = hashes.get(key);
      if (!entry) {
        bytes ??= new Uint8Array(await binary.arrayBuffer());
        const slice = bytes.subarray(offset, end);
        entry = {
          data: digest(slice),
          tail: positions ? digest(slice.subarray(positions)) : undefined,
        };
        hashes.set(key, entry);
      }
      end = offset;
      states[i] = {
        index: i,
        command,
        signature: JSON.stringify(rest),
        ...entry,
      };
    } else {
      const signature = JSON.stringify(command);
      states[i] = {
        index: i,
        command,
        signature,
        directed: frame?.directedFields.has(i),
      };
    }
  }
  // An optional mesh cache can disappear when a deformation returns to
  // rest. Keep the modifier separate from the imported object's lifetime.
  const result: Snapshot = new Map();
  for (let i = 0; i < commands.length; i++) {
    const c = commands[i]!;
    const modifier =
      typeof c.call === "string" &&
      c.call.endsWith(".modifiers.new") &&
      (c.args as Record<string, unknown>)?.type === "MESH_CACHE" &&
      c.as &&
      commands[i + 1]?.set === c.as;
    const key = modifier
      ? cachePrefix + c.call + ":" + c.as
      : (frame?.owners[i] ?? "");
    const group = result.get(key) ?? [];
    group.push(states[i]!);
    if (modifier) group.push(states[++i]!);
    result.set(key, group);
  }
  return result;
}

function changedFields(
  current: Command,
  previous: Command,
  written: Set<string> | undefined,
  refreshCache: boolean,
  overrides?: Set<string>,
) {
  const args = current.args as Record<string, unknown>;
  const old = previous.args as Record<string, unknown>;
  // Omitting a field cannot undo a previous assignment.
  if (Object.keys(old).some((key) => !Object.hasOwn(args, key))) return;
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) =>
        written?.has(key) ||
        overrides?.has(key) ||
        (refreshCache && key === "filepath") ||
        JSON.stringify(value) !== JSON.stringify(old[key]),
    ),
  );
}

// Undefined means that the command stream is not safe to patch. Never apply
// a prefix before the entire transition has been checked.
type Edit = { index: number; command: Command };
function noteFields(fields: Set<string>, command: Command) {
  if (command.set)
    for (const key of Object.keys(command.args as object)) fields.add(key);
  if (command.bulk) fields.add(String(command.field));
}

function compare(
  previous: State[],
  next: State[],
  callbackStart = Infinity,
  compiled?: Set<string>,
): Edit[] | undefined {
  if (previous.length !== next.length) return;
  const patch: Edit[] = [];
  const rebound = new Set<string>();
  const aliases = new Set<string>();
  for (const { command: c } of next)
    if (typeof c.as === "string") {
      if (aliases.has(c.as)) rebound.add(c.as);
      aliases.add(c.as);
    }
  // A callback can override an earlier assignment, and the worker always
  // owns final output settings. Preserve last-write order for changed fields.
  const written = new Map<unknown, Set<string>>();
  for (const [i, state] of next.entries()) {
    const before = previous[i]!;
    const c = state.command;
    const emit = (command: Command) => {
      patch.push({ index: state.index, command });
      if (compiled && state.index < callbackStart)
        noteFields(compiled, command);
    };
    const same = state.signature === before.signature;
    // A custom cache may be rewritten in place even when its path is stable.
    const cache = (c.args as Record<string, unknown>)?.cache_format === "PC2";
    if (before.directed && c.set && c.set === before.command.set) {
      emit(c);
      continue;
    }
    // Callback paths can refer to a compiled object through a different alias.
    // Only replay fields touched by compilation, preserving later overrides.
    const overrides = state.index >= callbackStart ? compiled : undefined;
    const earlier = c.set ? written.get(c.set) : undefined;
    const conflict =
      overrides?.size &&
      (c.set
        ? Object.keys(c.args as object).some((key) => overrides.has(key))
        : c.bulk && overrides.has(String(c.field)));
    if (
      same &&
      state.data === before.data &&
      !cache &&
      !c.volume &&
      !earlier &&
      !conflict
    )
      continue;
    // Scripts may mutate and return the same arrays on subsequent frames.
    const old = JSON.parse(before.signature) as Command;
    if (
      (c.set && c.set === old.set) ||
      (c.bulk && c.bulk === old.bulk && c.field === old.field)
    ) {
      if (c.set === "__bone" || String(c.set).includes(".edit_bones")) return;
      if (rebound.has(String(c.set ?? c.bulk).split(".")[0]!)) return;
      if (c.bulk) {
        emit(c);
        continue;
      }
      const args = changedFields(c, old, earlier, cache, overrides);
      if (!args) return;
      const keys = Object.keys(args);
      if (keys.length) {
        const fields = earlier ?? new Set<string>();
        for (const key of keys) fields.add(key);
        written.set(c.set, fields);
        emit({ set: c.set, args });
      }
    } else if (
      c.name === old.name &&
      c.as === old.as &&
      !rebound.has(String(c.as)) &&
      ((c.mesh && old.mesh) ||
        (c.primitive && old.primitive) ||
        (c.points && old.points && !c.strands && !old.strands))
    ) {
      emit({
        ...c,
        replace: true,
        positions: same && !!state.tail && state.tail === before.tail,
      });
    } else if (c.volume && old.volume) emit(c);
    else return;
  }
  return patch;
}

// Mesh replacement discards vertex groups, but the armature modifier survives.
// Replay only the group creation and weight batches emitted by rigProgram.
function restoreWeights(patch: Edit[], global: State[], callbackStart: number) {
  const groups = new Set<string>();
  for (const { command: c } of patch)
    if (c.mesh && c.replace && !c.positions)
      groups.add(objectPath(String(c.name)) + ".vertex_groups.new");
  if (!groups.size) return;
  let restoring = false;
  for (const state of global) {
    if (state.index >= callbackStart) break;
    const c = state.command;
    if (c.call !== "__weights.add")
      restoring = c.as === "__weights" && groups.has(String(c.call));
    if (restoring) patch.push(state);
  }
}

// Object creation order can vary between evaluations. Match by authoring ID,
// retaining the original command order for newly created objects.
export function changes(
  previous: Snapshot,
  next: Snapshot,
  callbackStart = Infinity,
  fallback?: (reason: string, owner?: string) => void,
): Command[] | undefined {
  const incompatible = (key: string, old: State[], group: State[]) => {
    fallback?.(
      old.length !== group.length
        ? "command-count-changed"
        : "incompatible-construction",
      key || undefined,
    );
  };
  const patch: Edit[] = [];
  const remove: Command[] = [];
  for (const [key, old] of previous) {
    if (next.has(key)) continue;
    if (!key) {
      fallback?.("shared-stream-removed");
      return;
    }
    if (key.startsWith(cachePrefix)) {
      if (old.length !== 2) {
        fallback?.("cache-layout-changed", key);
        return;
      }
      const c = old[0]!.command;
      remove.push({
        call: String(c.call).replace(/new$/, "remove"),
        args: { modifier: { ref: c.as } },
      });
      continue;
    }
    const objects = old.filter(
      ({ command: c }) =>
        c.mesh || c.points || c.primitive || c.call === "data.objects.new",
    );
    if (
      !objects.length ||
      old.some(
        ({ command: c }) =>
          c.call === "data.images.load" || String(c.call).endsWith(".copy"),
      )
    ) {
      fallback?.("unsafe-removal", key);
      return;
    }
    for (const { command: c } of objects.reverse())
      remove.push({
        call: "data.objects.remove",
        args: { object: { ref: c.as }, do_unlink: true },
      });
  }
  for (const [key, group] of next) {
    if (!key) continue;
    const old = previous.get(key);
    if (!old) {
      patch.push(...group);
      continue;
    }
    const delta = compare(old, group);
    if (!delta) {
      incompatible(key, old, group);
      return;
    }
    patch.push(...delta);
  }
  // Compare the shared stream last so callbacks see edits from every owner.
  const global = next.get("");
  if (global) {
    const old = previous.get("");
    if (!old) {
      fallback?.("shared-stream-added");
      return;
    }
    const fields = callbackStart < Infinity ? new Set<string>() : undefined;
    if (fields) for (const { command } of patch) noteFields(fields, command);
    const delta = compare(old, global, callbackStart, fields);
    if (!delta) {
      incompatible("", old, global);
      return;
    }
    restoreWeights(patch, global, callbackStart);
    patch.push(...delta);
  }
  // Sync view-layer bases before Blender evaluates render graphs. Otherwise
  // deleting an object leaves a dangling base in the evaluated scene.
  const edits = patch.sort((a, b) => a.index - b.index).map((s) => s.command);
  if (
    remove.length ||
    edits.some(
      (c) => c.call || (!c.replace && (c.primitive || c.mesh || c.points)),
    )
  )
    edits.push({ update: true });
  return [...remove, ...edits];
}
