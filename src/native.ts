import { maxFrame } from "./schema.ts";
import { namedItem } from "./rna.ts";
import { bakeTexture } from "./texture.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { SceneSnapshot, type Snapshot } from "./spatial.ts";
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
  spatial(): Promise<SceneSnapshot>;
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
  send: (commands: Command[]) => Promise<unknown>,
) {
  const pending: Command[] = [];
  let serial = 0;
  let queue: Promise<unknown> = Promise.resolve();
  function flush(last?: Command) {
    if (last) pending.push(last);
    const batch = pending.splice(0);
    if (batch.length) queue = queue.then(() => send(batch));
    return queue;
  }
  const api: Session = {
    async spatial() {
      const dir = mkdtempSync(join(tmpdir(), "asd3d-snapshot-"));
      try {
        const snapshot = join(dir, "geometry.bin");
        const info = (await flush({ snapshot })) as Snapshot;
        return new SceneSnapshot(info, readFileSync(snapshot));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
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
type FrameCommands = { commands: Command[]; finish: Command[] };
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
  const proc = Bun.spawn(
    [executable, "--background", "--factory-startup", "--threads", "0"],
    {
      cwd: folder,
      env: { ...process.env, ASD3D_NATIVE_JOB: job },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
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
        const active = /^ASD3D_BACKEND (cycles|eevee) (cpu|metal) (.+)$/.exec(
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
        receiver = undefined;
        rejectPending = undefined;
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
  let started = false,
    closed = false;
  function send(commands: Command[]) {
    if (receiver) throw Error("Concurrent engine requests");
    if (proc.exitCode !== null || proc.signalCode) throw failure();
    const line = JSON.stringify(commands) + "\n";
    return new Promise<unknown>((resolve, reject) => {
      receiver = resolve;
      rejectPending = reject;
      proc.stdin.write(line);
      Promise.resolve(proc.stdin.flush()).catch(reject);
    });
  }
  return {
    async frame({ commands, finish }: FrameCommands, programs: Program[]) {
      backend = undefined;
      const initial = started
        ? [
            { op: "wm.read_factory_settings", args: { use_empty: false } },
            ...commands,
          ]
        : commands;
      started = true;
      if (initial.length) await send(initial);
      if (programs.length) await direct(programs, send);
      if (finish.length) await send(finish);
      return backend as
        { engine: string; device: string; hardware: string } | undefined;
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
      { commands: [], finish: [], resources: engine.resources, device: "cpu" },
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
