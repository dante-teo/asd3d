// @ts-expect-error Bun embeds the project API as text.
import api from "../runtime/asd3d.ts" with { type: "text" };
import guide from "../docs/project.md" with { type: "text" };
import setup from "../runtime/starter.txt" with { type: "text" };
import animate from "../runtime/animate.txt" with { type: "text" };

const overview = `Keep one production in a .asd3d folder. JSON manifests connect reusable
assets and scenes to shots. Write declarative TypeScript for 3D work.
Inspect existing projects before editing. Validate changes, then preview
a frame before rendering the full shot. Render only trusted TypeScript.`;

const preview =
  "asd3d render Film.asd3d --shot turn --frame 12 --scale 25 --samples 2 --out drafts --json";

const lessons = [
  {
    id: "start",
    summary: "Create a project and preview your first frame",
    intro: `From the repository use ./asd3d in place of asd3d. Choose an unused
package name. For an existing project, skip init and use its actual shot IDs.

    asd3d init Film.asd3d
    asd3d inspect Film.asd3d --json
    asd3d validate Film.asd3d

The starter has one studio scene shared by poster (still) and turn (video).
Edit scenes/studio/setup.ts for both shots or shots/turn/animate.ts for
the animation alone. Validate after editing. Only render trusted projects.

    asd3d doctor
    ${preview}

Open the returned path to check framing and lighting. The unchanged starter
produces drafts/turn.0000012.png. Use "asd3d skills scenes" to study the setup.`,
    sections: [],
  },
  {
    id: "project",
    summary: "Inspect an existing project and trace dependencies",
    intro: `Start with asd3d inspect Film.asd3d --json and read project.json.
Use the IDs returned by inspect. Examples below use a custom room scene.
Run asd3d schema shot for exact fields (also project, scene, asset, script).
Run asd3d validate Film.asd3d after changes. Neither command executes project code.`,
    sections: ["# Project format 2", "## Project", "## How references work"],
  },
  {
    id: "assets",
    summary: "Import models and share TypeScript modules",
    intro: `For a custom room scene, copy inputs into the package:

    asd3d add Film.asd3d asset lamp lamp.glb
    asd3d add Film.asd3d script studio light.ts

For a model with external textures, use a folder instead of the first command:

    asd3d add Film.asd3d asset lamp LampFolder --source lamp.gltf

Declare both IDs in the scene's uses list, then load them in setup.ts.
Check consumers with asd3d inspect Film.asd3d --ref asset:lamp before editing.`,
    sections: ["## Assets and shared scripts"],
  },
  {
    id: "scenes",
    summary: "Build geometry, materials, lighting and a camera in TypeScript",
    intro: `Use asd3d add Film.asd3d scene room to create another scene.
Keep shared geometry and lights in the scene. Name objects used by shots.
Here is the starter scenes/studio/setup.ts, complete with an active camera.`,
    typescript: setup,
    sections: ["## Scenes"],
  },
  {
    id: "api",
    summary: "Look up every node, material, transform and frame field",
    intro:
      "Use asd3d skills scenes for a complete scene. Import helpers from the project’s asd3d.ts.",
    sections: ["## Node reference", "## Frame context"],
  },
  {
    id: "native",
    summary:
      "Edit meshes with BMesh and use native data, operators, rigging and keyframes",
    intro:
      "Run asd3d native describe on a live path or types.TypeName to look up fields and methods.",
    sections: ["## Native operations"],
  },
  {
    id: "physics",
    summary: "Simulate fire, smoke, water, cloth, soft bodies and rigid bodies",
    intro:
      "Use TypeScript to control native solvers. Preview with asd3d render and --frame before exporting a movie.",
    sections: ["## Physics and volumes"],
  },
  {
    id: "baking",
    summary:
      "Bake lighting for EEVEE, Cycles texture maps and simulation frames",
    intro:
      "Bake fixed geometry by scene and simulation data by shot. Use only trusted TypeScript projects.",
    sections: ["## Baking and reuse"],
  },
  {
    id: "shots",
    summary: "Create stills, animate a shot and make variations",
    intro: `For an existing scene named room, create shots with:

    asd3d add Film.asd3d shot cover --scene room
    asd3d add Film.asd3d shot pan --scene room --video

For the camera move below, save move.ts beside shots/pan/shot.json and
set its script field as shown. For object animation, the starter's turn
shot instead targets the ring created by the studio scene:`,
    typescript: animate,
    sections: ["## Shots"],
  },
  {
    id: "render",
    summary: "Preview, export and check results",
    intro: `Rendering executes project TypeScript with your permissions. Only render
trusted projects. Use --engine cycles for CPU or Metal and --engine eevee for Metal graphics. Check the renderer and FFmpeg with asd3d doctor. Validate
manifests first, then preview a representative frame in a separate folder.

    asd3d validate Film.asd3d
    ${preview}

Inspect the image. For motion, also check the first and last frames.
Omit preview overrides for final output. Use --all in place of --shot ID
to render every shot. Matching files in Film.renders are replaced on success.

    asd3d render Film.asd3d --shot poster --json
    asd3d render Film.asd3d --shot turn --json`,
    sections: ["## CLI results and errors"],
  },
  {
    id: "resume",
    summary: "Recover interrupted videos and inspect cached frames",
    intro: `Use the original shot ID and output directory. Only resume trusted
projects. Check with --dry-run and only delete cached frames on request.`,
    sections: ["## Resuming video"],
  },
  {
    id: "modeling",
    summary:
      "Build meshes, scatter instances, animate rigs and finish surfaces",
    intro:
      "Import the geometry and animation helpers from your package's asd3d.ts. Start with a small mesh and inspect it before adding detail.",
    sections: ["## Modeling and characters"],
  },
  {
    id: "review",
    summary: "Direct cameras and measure framing, contact and motion",
    intro:
      "Run asd3d validate before using review or profile on trusted projects.",
    sections: ["## Shot review"],
  },
  {
    id: "delivery",
    summary: "Compare previews, benchmark shots and verify exported frames",
    intro:
      "Use asd3d preview to check trusted shots before exporting. Keep deliverables outside the project.",
    sections: ["## Preview and delivery"],
  },
];

export function guideSections(markdown: string, headings: string[]) {
  // Keep level-three subsections with their parent in the embedded guide.
  const parts = markdown
    .replaceAll("\r\n", "\n")
    .trim()
    .split(/^(?=##? )/m);
  return headings.map((heading) => {
    const part = parts.find((text) => text.startsWith(heading + "\n"));
    if (!part) throw new Error(`Missing project guide section: ${heading}`);
    return part.trim();
  });
}

function lessonContent({
  intro,
  typescript,
  sections,
}: (typeof lessons)[number]) {
  const blocks = [intro];
  if (typescript)
    blocks.push(["```typescript", typescript.trim(), "```"].join("\n"));
  if (sections.length) blocks.push(...guideSections(guide, sections));
  return blocks.join("\n\n");
}

export function skills(id?: string) {
  const usage = "asd3d skills [topic | --search WORDS] [--json]";
  if (id === undefined) {
    const topics = lessons.map(({ id, summary }) => ({ id, summary }));
    const list = topics.map(
      (t) => `  asd3d skills ${t.id.padEnd(9)} ${t.summary}`,
    );
    return {
      data: { usage, overview, topics },
      text: [usage, overview, list.join("\n")].join("\n\n"),
    };
  }
  const topic = lessons.find((t) => t.id === id);
  if (!topic)
    throw new Error(`Unknown topic "${id}". Run asd3d skills to list topics.`);
  const { summary } = topic;
  const content = lessonContent(topic);
  return {
    data: { id, summary, content },
    text: `# ${summary}\n\n${content}\n\nAll topics: asd3d skills`,
  };
}

// Index the embedded source and guide only. This works offline, even in an
// empty directory or when no native installation is present.

export function searchSkills(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) throw Error("Enter an API name or topic");
  const rows: { section: string; text: string; score: number }[] = [];
  function add(section: string, line: string, bonus = 0) {
    const lower = line.toLowerCase();
    if (
      !terms.every(
        (term) => lower.includes(term) || section.toLowerCase().includes(term),
      )
    )
      return;
    const score =
      bonus +
      terms.reduce((n, t) => n + Number(lower.includes(t)), 0) +
      Number(lower.includes(terms.join(" ")));
    rows.push({ section, text: line.trim(), score });
  }
  let section = "Project";
  for (const line of guide.split("\n")) {
    if (line.startsWith("#")) section = line.replace(/^#+ /, "");
    if (line.trim().length > 4 && !line.startsWith("```")) add(section, line);
  }
  let block = "";
  // Join wrapped function declarations, including overloads, without
  // indexing their implementation as public API.
  const declarations = (api as string).replace(
    /^export function [^\n]*\(\n[\s\S]*?^\)[^\n]*/gm,
    (signature) => signature.replace(/\s*\n\s*/g, " "),
  );
  let inFunction = false;
  for (const line of declarations.split("\n")) {
    if (line.startsWith("export "))
      inFunction = line.startsWith("export function");
    else if (inFunction) continue;
    const key = /^export (?:type|interface|function|const) (\w+)/.exec(
      line,
    )?.[1];
    if (key) block = key;
    if (key || /^ +\w+\??[:(]/.test(line)) {
      if (!terms.some((t) => line.toLowerCase().includes(t))) continue;
      add("asd3d.ts / " + block, line, key ? 3 : 1);
    }
  }
  const results = rows
    .sort((a, b) => b.score - a.score)
    .slice(0, 24)
    .map(({ section, text }) => ({ section, text }));
  return {
    data: { query, results },
    text:
      results.map((r) => r.section + "  " + r.text).join("\n") || "No matches",
  };
}
