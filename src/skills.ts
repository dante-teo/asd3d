import guide from "../docs/project.md" with { type: "text" };
import setup from "../runtime/starter.py" with { type: "text" };
import animate from "../runtime/animate.py" with { type: "text" };

const overview = `Keep one production in a .asd3d folder. JSON manifests connect reusable
assets and scenes to shots. Write ordinary Blender Python (bpy) for 3D work.
Inspect existing projects before editing. Validate changes, then preview
a frame before rendering the full shot. Render only trusted Python.`;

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
Edit scenes/studio/setup.py for both shots or shots/turn/animate.py for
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
Run asd3d validate Film.asd3d after changes. Neither command runs Python.`,
    sections: ["# Project format 1", "## Project", "## How references work"],
  },
  {
    id: "assets",
    summary: "Import models and share Python modules",
    intro: `For a custom room scene, copy inputs into the package:

    asd3d add Film.asd3d asset lamp lamp.glb
    asd3d add Film.asd3d script studio light.py

For a model with external textures, use a folder instead of the first command:

    asd3d add Film.asd3d asset lamp LampFolder --source lamp.gltf

Declare both IDs in the scene's uses list, then load them in setup.py.
Check consumers with asd3d inspect Film.asd3d --ref asset:lamp before editing.`,
    sections: ["## Assets and shared scripts", "## Scenes"],
  },
  {
    id: "scenes",
    summary: "Build geometry, materials, lighting and a camera with bpy",
    intro: `Use asd3d add Film.asd3d scene room to create another scene.
Keep shared geometry and lights in the scene. Name objects used by shots.
Here is the starter scenes/studio/setup.py, complete with an active camera.`,
    python: setup,
    sections: ["## Python runtime"],
  },
  {
    id: "shots",
    summary: "Create stills, animate a shot and make variations",
    intro: `For an existing scene named room, create shots with:

    asd3d add Film.asd3d shot cover --scene room
    asd3d add Film.asd3d shot pan --scene room --video

For the camera move below, save move.py beside shots/pan/shot.json and
set its script field as shown. For object animation, the starter's turn
shot instead targets the Ring created by the studio scene:`,
    python: animate,
    sections: ["## Shots"],
  },
  {
    id: "render",
    summary: "Preview, export and check results",
    intro: `Rendering executes project Python with your permissions. Only render
trusted projects. Check Blender and FFmpeg with asd3d doctor. Validate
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
];

export function guideSections(markdown: string, headings: string[]) {
  // Keep level-three subsections with their parent in the embedded guide.
  const parts = markdown.replaceAll("\r\n", "\n").trim().split(/^(?=##? )/m);
  return headings.map((heading) => {
    const part = parts.find((text) => text.startsWith(heading + "\n"));
    if (!part) throw new Error(`Missing project guide section: ${heading}`);
    return part.trim();
  });
}

function lessonContent({ intro, python, sections }: (typeof lessons)[number]) {
  const blocks = [intro];
  if (python) blocks.push(["```python", python.trim(), "```"].join("\n"));
  if (sections.length) blocks.push(...guideSections(guide, sections));
  return blocks.join("\n\n");
}

export function skills(id?: string) {
  const usage = "asd3d skills [topic] [--json]";
  if (id === undefined) {
    const topics = lessons.map(({ id, summary }) => ({ id, summary }));
    const list = topics.map((t) => `  asd3d skills ${t.id.padEnd(9)} ${t.summary}`);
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
