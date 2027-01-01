import {
  changes,
  recordable,
  snapshot,
  type Snapshot as SceneState,
  type SequenceFrame,
} from "./incremental.ts";
import { maxFrame } from "./schema.ts";
import { namedItem } from "./rna.ts";
import { bakeTexture } from "./texture.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { lightingSnapshot, SceneSnapshot, type Snapshot } from "./spatial.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ref,
  type Native,
  type NativeInfo,
  type Graph,
  type Fields,
  type MeshResult,
  type EditInfo,
} from "../runtime/asd3d.ts";
export type Command = Record<string, unknown>;
export type MeshSize = { vertices: number; corners: number };
export type Session = Omit<Native, "spatial"> & {
  enqueue(commands: Command[]): void;
  spatial(): Promise<SceneSnapshot>;
  lightingSnapshot(): Promise<ReturnType<typeof lightingSnapshot>>;
  properties(paths: string[]): Promise<unknown[]>;
  capture(
    mesh: string,
    file: string,
    uv?: string,
    dual?: boolean,
  ): Promise<MeshSize>;
};
export type Program = (api: Session) => void | Promise<void>;

// Allocate the nodes before wiring them so forward references work.
export function wire(
  commands: Command[],
  tree: string,
  spec: Graph,
  alias: () => string,
) {
  const names = new Map<string, string>();
  const path = (key: string) =>
    names.get(key) ?? namedItem(tree + ".nodes", key);
  const slot = (key: string | number) =>
    typeof key === "number" || /^\d+$/.test(key)
      ? String(Number(key))
      : JSON.stringify(key);
  for (const [name, { type, fields }] of Object.entries(spec)) {
    if (type) {
      const as = alias();
      names.set(name, as);
      commands.push({ call: tree + ".nodes.new", args: { type }, as });
    }
    if (type || fields)
      commands.push({
        set: path(name),
        args: { ...(type ? { name } : {}), ...fields },
      });
  }
  for (const [name, { inputs }] of Object.entries(spec)) {
    for (const [socket, value] of Object.entries(inputs ?? {})) {
      const input = path(name) + ".inputs[" + slot(socket) + "]";
      if (value && typeof value === "object" && "from" in value) {
        const output =
          path(value.from) + ".outputs[" + slot(value.socket ?? 0) + "]";
        commands.push({
          call: tree + ".links.new",
          args: { input: ref(input), output: ref(output) },
        });
      } else commands.push({ set: input, args: { default_value: value } });
    }
  }
}

// Mutations batch until a read or the end of the program. Each read sees earlier writes.
export async function direct(
  programs: Program[],
  send: (commands: Command[], read: boolean) => Promise<unknown>,
) {
  const pending: Command[] = [];
  let serial = 0;
  let queue: Promise<unknown> = Promise.resolve();
  function flush(last?: Command) {
    if (last) pending.push(last);
    const batch = pending.splice(0);
    if (batch.length) queue = queue.then(() => send(batch, !!last));
    return queue;
  }
  async function readSnapshot<T>(create: (data: Snapshot, bytes: Buffer) => T) {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-snapshot-"));
    try {
      const snapshot = join(dir, "geometry.bin");
      const info = (await flush({ snapshot })) as Snapshot;
      return create(info, readFileSync(snapshot));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const api: Session = {
    enqueue(commands) {
      for (const command of commands) pending.push(command);
    },
    spatial: () =>
      readSnapshot((data, bytes) => new SceneSnapshot(data, bytes)),
    lightingSnapshot: () => readSnapshot(lightingSnapshot),
    properties: (paths) =>
      paths.length
        ? (flush({ properties: paths }) as Promise<unknown[]>)
        : Promise.resolve([]),
    bake: (object, options) => bakeTexture(api, [object], options),
    capture: (capture, file, uv, dual) =>
      flush({ capture, file, uv, dual }) as Promise<MeshSize>,
    edits: (edits = "") => flush({ edits }) as Promise<string[]>,
    operation: (operation) => flush({ operation }) as Promise<EditInfo>,
    edit: (edit, operation, args) =>
      flush({ edit, operation, args }) as Promise<MeshResult>,
    op(op, args, as) {
      pending.push({ op, args, as });
    },
    set(set, args) {
      pending.push({ set, args });
    },
    nodes(tree, nodes) {
      wire(pending, tree, nodes, () => "__node" + ++serial);
    },
    call(call, args, as) {
      pending.push({ call, args, as });
    },
    key(key, frame, args) {
      pending.push({ key, frame, args });
    },
    types: (types = "") => flush({ types }) as Promise<string[]>,
    operators: (operators = "") => flush({ operators }) as Promise<string[]>,
    operator: (operator) =>
      flush({ operator }) as Promise<NativeInfo & { poll: boolean }>,
    update() {
      pending.push({ update: true });
    },
    custom(custom, args) {
      pending.push({ custom, args });
    },
    values: (bulk, field) => flush({ bulk, field }) as Promise<number[]>,
    assign(bulk, field, values) {
      pending.push({ bulk, field, values: Array.from(values) });
    },
    simulate(from, to) {
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from > to ||
        from < 0 ||
        to > maxFrame
      )
        throw Error("Invalid simulation frame range");
      pending.push({ simulate: from, to });
    },
    select(path) {
      pending.push(
        { update: true },
        { op: "object.select_all", args: { action: "DESELECT" } },
        { call: path + ".select_set", args: { state: true } },
        { set: "layer.objects", args: { active: ref(path) } },
      );
    },
    get: <T>(get: string) => flush({ get }) as Promise<T>,
    invoke: <T>(call: string, args?: Fields, as?: string) =>
      flush({ call, args, as }) as Promise<T>,
    describe: (describe) => flush({ describe }) as Promise<NativeInfo>,
  };
  for (const program of programs) await program(api);
  await flush();
}

type Settings = { resources: string; device: string };
export type MotionFrame = {
  plan(writes: Command[]): Command[] | "validate" | "isolate";
  observe: Program;
};
type FrameCommands = {
  commands: Command[];
  sequence?: SequenceFrame;
  motion?: MotionFrame;
  binary?: { file: string; bytes: Blob };
  finish?: Command[];
  render?: Command;
};

// A runner owns exactly one Blender Main at a time. Keep planning independent
// of the stdin transport so transitions can be checked without a renderer.
export function frameRunner(send: (batch: Command[]) => Promise<unknown>) {
  let started = false;
  let previous: SceneState | undefined;

  return async function runFrame(
    { commands, sequence, finish = [], render, motion, binary }: FrameCommands,
    programs: Program[],
  ) {
    const start = performance.now();
    async function submit(batch: Command[]) {
      if (!batch.length) return;
      const data = sequence ?? binary;
      if (data?.bytes.size && batch.some((c) => c.file === data.file))
        await Bun.write(data.file, data.bytes);
      await send(batch);
    }
    async function fresh(batch: Command[]) {
      const reset = started ? [{ reset: true }] : [];
      started = true;
      previous = undefined;
      await submit([...reset, ...batch]);
    }

    // A native observation commits all pending construction on a clean scene.
    // Continue the same invocation so a callback never runs twice.
    let isolated = !sequence && !motion;
    let owner: string | undefined;
    let reason = isolated
      ? "single-or-isolated"
      : previous
        ? undefined
        : "cold-start";
    const recorded: Command[] = [];
    if (isolated) await fresh(commands);
    const collect =
      (internal: boolean) => async (batch: Command[], read: boolean) => {
        if (
          !isolated &&
          !read &&
          (internal || motion || batch.every(recordable))
        ) {
          for (const c of batch) recorded.push(c);
          return;
        }
        if (!isolated) {
          const blocked = read
            ? batch.at(-1)
            : batch.find((c) => !recordable(c));
          reason = read
            ? "native-read"
            : blocked?.simulate !== undefined
              ? "simulation"
              : blocked?.key
                ? "keyframe"
                : blocked?.op
                  ? "operator:" + blocked.op
                  : "unsupported:" +
                    String(
                      blocked?.call ??
                        blocked?.set ??
                        Object.keys(blocked ?? {})[0],
                    );
          await fresh([...commands, ...recorded]);
          isolated = true;
        }
        return send(batch);
      };
    if (sequence?.rig) await direct([sequence.rig], collect(true));
    const callbackStart = commands.length + recorded.length;
    await direct(programs, collect(false));
    const evaluated = performance.now();
    let submitted = 0;
    const patch = isolated ? undefined : motion?.plan(recorded);
    const needsFinish = isolated || patch === "validate" || patch === "isolate";
    if (Array.isArray(patch)) {
      reason = undefined;
      submitted = patch.length;
      await submit(patch);
    } else if (sequence && !isolated) {
      const full = [...commands, ...recorded, ...finish];
      const next = await snapshot(full, sequence);
      const delta =
        previous &&
        changes(
          previous,
          next,
          programs.length ? callbackStart : Infinity,
          (why, name) => {
            reason = why;
            owner = name;
          },
        );
      if (delta) await submit(delta);
      else {
        if (previous) reason ??= "incompatible-construction";
        else if (started) reason = "previous-isolated";
        if (started && process.env.ASD3D_TRACE)
          console.error("ASD3D fallback: incompatible construction");
        await fresh(full);
      }
      previous = next;
      submitted = delta?.length ?? full.length;
    } else {
      // Construction may already have been flushed by a native read.
      if (!isolated) {
        reason = started ? "smart-lighting-validation" : "cold-start";
        await fresh([...commands, ...recorded]);
        isolated = patch === "isolate";
      }
      submitted = commands.length + recorded.length;
      if (motion)
        await direct([motion.observe], async (batch) => {
          submitted += batch.length;
          return send(batch);
        });
    }
    if (sequence?.direction) await direct([sequence.direction], send);
    // Never reapply scene.render.engine to a retained Cycles context.
    if (needsFinish) {
      await submit(finish);
      submitted += finish.length;
    }
    const rendering = performance.now();
    if (isolated) {
      if (process.env.ASD3D_TRACE)
        console.error("ASD3D fallback: isolated frame");
      if (render) await send([render]);
    } else if (render) await send([{ ...render, persistent: true }]);
    return {
      mode: isolated ? "isolated" : reason ? "rebuild" : "incremental",
      reason,
      owner,
      prepareMs: rendering - start,
      renderMs: performance.now() - rendering,
      submitted,
      total: commands.length + recorded.length + finish.length,
      evaluated,
      callbacks: evaluated - start,
    };
  };
}
export async function nativeSession(
  executable: string,
  folder: string,
  settings: Settings,
  verbose = false,
) {
  const job = join(folder, "native.json");
  await Bun.write(
    job,
    JSON.stringify({ ...settings, commands: [], finish: [] }),
  );
  const proc = Bun.spawn([executable], {
    cwd: folder,
    env: { ...process.env, ASD3D_NATIVE_JOB: job },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  let tail = "";
  let backend: { engine: string; device: string; hardware: string } | undefined;
  let receiver: ((v: unknown) => void) | undefined;
  let rejectPending: ((e: Error) => void) | undefined;
  const stop = () => proc.kill("SIGTERM");
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  async function drain(stream: ReadableStream<Uint8Array>, output: boolean) {
    const decoder = new TextDecoder();
    let partial = "";
    for await (const data of stream) {
      const text = decoder.decode(data, { stream: true });
      if (verbose) process.stderr.write(text);
      tail = (tail + text).slice(-5000);
      if (!output) continue;
      const lines = (partial + text).split("\n");
      partial = lines.pop()!;
      for (const line of lines) {
        const active = /^ASD3D_BACKEND (cycles|annabelle) (cpu|metal) (.+)$/.exec(
          line,
        );
        if (active)
          backend = {
            engine: active[1]!,
            device: active[2]!,
            hardware: active[3]!,
          };
        if (!line.startsWith("ASD3D_REPLY ")) continue;
        const resolve = receiver;
        const value = JSON.parse(line.slice(12));
        resolve?.(value);
      }
    }
  }
  const done = Promise.all([
    proc.exited,
    drain(proc.stdout, true),
    drain(proc.stderr, false),
  ]);
  const failure = () =>
    new Error(
      "Native engine exited (" +
        (proc.signalCode ?? proc.exitCode) +
        ")\n" +
        tail.trim(),
    );
  done.then(
    () => rejectPending?.(failure()),
    (error) => rejectPending?.(error),
  );
  let closed = false;
  const trace = !!process.env.ASD3D_TRACE;
  let serialization = 0,
    roundtrip = 0;
  function send(commands: Command[]) {
    if (receiver) throw Error("Concurrent engine requests");
    if (proc.exitCode !== null || proc.signalCode) throw failure();
    const start = performance.now();
    // One JSON line per reply on protocol v3. Pipeline independent reads
    // in a single write, keeping all preceding mutations in the first line.
    const paths = commands.at(-1)?.properties as string[] | undefined;
    const line = paths
      ? paths
          .map((get, i) =>
            JSON.stringify(i ? [{ get }] : [...commands.slice(0, -1), { get }]),
          )
          .join("\n") + "\n"
      : JSON.stringify(commands) + "\n";
    const replies: unknown[] = [];
    return new Promise<unknown>((resolve, reject) => {
      const sent = performance.now();
      serialization += sent - start;
      receiver = (value) => {
        if (paths) {
          replies.push(value);
          if (replies.length < paths.length) return;
        }
        receiver = undefined;
        rejectPending = undefined;
        roundtrip += performance.now() - sent;
        resolve(paths ? replies : value);
      };
      rejectPending = reject;
      proc.stdin.write(line);
      Promise.resolve(proc.stdin.flush()).catch(reject);
    });
  }
  const runFrame = frameRunner(send);
  return {
    pid: proc.pid,
    async spatial() {
      let snapshot!: SceneSnapshot;
      await direct(
        [
          async (b) => {
            snapshot = await b.spatial();
          },
        ],
        send,
      );
      return snapshot;
    },
    async frame(frame: FrameCommands, programs: Program[]) {
      backend = undefined;
      serialization = roundtrip = 0;
      const stats = await runFrame(frame, programs);
      if (trace && stats)
        console.error(
          "ASD3D_FRAME",
          stats.submitted,
          stats.total,
          performance.now() - stats.evaluated - roundtrip - serialization,
          serialization,
          roundtrip,
          stats.callbacks,
        );
      const actual = backend as
        { engine: string; device: string; hardware: string } | undefined;
      return (
        actual && {
          ...actual,
          stats: {
            ...stats,
            serializationMs: serialization,
            roundtripMs: roundtrip,
          },
        }
      );
    },
    async close(abort = false) {
      if (closed) return;
      closed = true;
      try {
        if (abort) {
          if (proc.exitCode === null) stop();
        } else {
          proc.stdin.write("end\n");
          await proc.stdin.end();
        }
        const [status] = await done;
        if (!abort && status !== 0) throw failure();
      } finally {
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
      }
    },
  };
}

export async function nativeFrame(
  executable: string,
  folder: string,
  request: Settings & FrameCommands,
  programs: Program[],
  verbose = false,
) {
  const { resources, device } = request;
  const session = await nativeSession(
    executable,
    folder,
    { resources, device },
    verbose,
  );
  let failed = true;
  try {
    const actual = await session.frame(request, programs);
    failed = false;
    return actual;
  } finally {
    await session.close(failed);
  }
}

export async function query(
  engine: { executable: string; resources: string },
  kind: string,
  value: string,
) {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-query-"));
  try {
    let result: unknown;
    await nativeFrame(
      engine.executable,
      dir,
      { commands: [], resources: engine.resources, device: "cpu" },
      [
        async (api) => {
          switch (kind) {
            case "edits":
              result = await api.edits(value);
              break;
            case "edit":
              result = await api.operation(value);
              break;
            case "types":
              result = await api.types(value);
              break;
            case "operators":
              result = await api.operators(value);
              break;
            case "operator":
              result = await api.operator(value);
              break;
            case "describe":
              result = await api.describe(value);
              break;
            default:
              throw Error("Unknown native query " + kind);
          }
        },
      ],
    );
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
