import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { loadBakes } from "./bakes.ts";
import { framePath } from "./cache.ts";
import { engine } from "./engine.ts";
import {
  plan,
  workerRequest,
  workerCommand,
  type Work,
  type Options,
} from "./jobs.ts";
import { stamp } from "./preview.ts";
import { loadProject } from "./project.ts";
import page from "../runtime/preview.txt" with { type: "text" };

const control = z.strictObject({
  frame: z.number().nonnegative().optional(),
  camera: z.string().min(1).nullable().optional(),
  object: z.string().min(1).nullable().optional(),
  at: z.tuple([z.number(), z.number()]).optional(),
});
type Control = z.infer<typeof control>;
type Reply = { inspection?: { name: string } };

function connect(job: Work) {
  const file = join(job.work, "job.json");
  writeFileSync(file, JSON.stringify(job));
  let pending:
    | { resolve: (reply: Reply) => void; reject: (error: Error) => void }
    | undefined;
  const child = Bun.spawn(workerCommand(file), {
    cwd: job.root,
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
    ipc(message) {
      pending?.resolve(message as Reply);
      pending = undefined;
    },
  });
  let tail = "";
  const done = (async () => {
    for await (const chunk of child.stderr) {
      if (job.verbose) process.stderr.write(chunk);
      tail = (tail + Buffer.from(chunk).toString()).slice(-4096);
    }
    await child.exited;
    pending?.reject(Error(tail || "Preview worker stopped"));
    pending = undefined;
  })();
  return {
    async draw(request: Control) {
      if (child.exitCode !== null || child.signalCode)
        throw Error(tail || "Preview worker exited");
      return new Promise<Reply>((resolve, reject) => {
        pending = { resolve, reject };
        child.stdin.write(JSON.stringify(request) + "\n");
        Promise.resolve(child.stdin.flush()).catch(reject);
      });
    },
    async close() {
      if (child.exitCode === null && !child.signalCode) await child.stdin.end();
      await done;
    },
  };
}

// One serialized controller for both the browser and JSON clients. Reloads
// replace the Bun worker too, so transitive imports cannot stay in its cache.
export async function interactivePreview(
  root: string,
  id: string,
  opts: Options,
  port = 0,
) {
  const renderer = engine();

  let channel: ReturnType<typeof connect> | undefined;
  let job: Work | undefined;
  let current: Control = {};
  let revision = 0;
  let state: Record<string, unknown> = {};
  let image: Buffer | undefined;
  let last = "";
  let closed = false;
  let queue = Promise.resolve();
  async function draw(request: Control) {
    if (closed) throw Error("Session closed");
    const version = stamp(root);
    if (version !== last || !job || !channel) {
      last = version;
      await channel?.close();
      channel = undefined;
      const lib = loadProject(root);
      const resource = lib.get("shot:" + id);
      if (resource.kind !== "shot") throw Error("Expected shot");
      const planned = plan(
        lib,
        resource.data,
        resource.data.type === "video" ? { ...opts, frame: undefined } : opts,
      );
      const caches = await loadBakes(lib, planned, opts, renderer.commit);
      job = {
        ...workerRequest(
          { ...planned, ...caches, format: "png", video: false },
          work,
          renderer,
          opts,
        ),
        interactive: true,
      };
      channel = connect(job);
      if (current.frame !== undefined)
        current.frame = Math.max(job.start, Math.min(job.end, current.frame));
    }
    const frame = request.frame ?? current.frame ?? job.start;
    if (
      frame < job.start ||
      frame > job.end ||
      (job.simulation && !Number.isInteger(frame))
    )
      throw Error("Frame outside the available timeline");
    const command = { ...current, ...request, frame };
    let reply: Reply;
    try {
      reply = await channel.draw(command);
    } catch (err) {
      await channel.close();
      channel = undefined;
      throw err;
    }
    current = { frame, camera: command.camera, object: reply.inspection?.name };
    image = readFileSync(framePath(work, 0, "png"));
    state = {
      ...reply,
      start: job.start,
      end: job.end,
      shot: id,
      revision: ++revision,
    };
    return state;
  }
  function change(request: Control) {
    const result = queue.then(() => draw(request));
    queue = result.then(
      () => {},
      (error) => {
        state = { ...state, error: String(error), revision: ++revision };
      },
    );
    return result;
  }
  const prefix = "/" + crypto.randomUUID() + "/";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 8192,
    idleTimeout: 0,
    async fetch(req, server) {
      const url = new URL(req.url);
      const origin = req.headers.get("origin");
      if (
        url.host !== server.url.host ||
        (origin && origin !== server.url.origin) ||
        !url.pathname.startsWith(prefix)
      )
        return new Response("Forbidden", { status: 403 });
      const route = url.pathname.slice(prefix.length);
      const headers = {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      };
      if (req.method === "GET") {
        if (!route)
          return new Response(page, {
            headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
          });
        if (route === "state") return Response.json(state, { headers });
        if (route === "image" && image)
          return new Response(new Uint8Array(image), {
            headers: { ...headers, "Content-Type": "image/png" },
          });
      }
      if (
        route === "state" &&
        req.method === "POST" &&
        req.headers.get("content-type")?.startsWith("application/json")
      ) {
        try {
          return Response.json(await change(control.parse(await req.json())), {
            headers,
          });
        } catch (error) {
          return Response.json({ error: String(error) }, { status: 400 });
        }
      }
      return new Response("Not found", { status: 404 });
    },
  });
  const work = mkdtempSync(join(tmpdir(), "asd3d-live-"));
  async function close() {
    closed = true;
    await server.stop(true);
    await queue;
    try {
      await channel?.close();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  try {
    await change({ frame: opts.frame });
  } catch (error) {
    await close();
    throw error;
  }
  let refreshing = false;
  const timer = setInterval(async () => {
    if (refreshing || stamp(root) === last) return;
    refreshing = true;
    try {
      await change({});
    } catch {
      /* preserve the last good image */
    } finally {
      refreshing = false;
    }
  }, 350);
  return {
    url: new URL(prefix, server.url).href,
    async close() {
      clearInterval(timer);
      await close();
    },
  };
}
