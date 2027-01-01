import type { Nodes } from "../runtime/asd3d.ts";
import type { Analysis } from "./jobs.ts";
import { lightingNodes } from "./lighting.ts";
import type { SceneSnapshot } from "./spatial.ts";

function profile(
  s: SceneSnapshot,
  base: Nodes,
  nodes: Nodes,
  parts: Record<string, string[]>,
) {
  const shared = lightingNodes(base, { profile: true });
  const shot = lightingNodes(nodes, { profile: true });
  const eligibility = [...shot.eligibility].map(([name, decision]) => {
    const common = { name, parts: parts[name] };
    if (!shared.eligibility.has(name))
      return { ...common, eligible: false, reason: "shot only" };
    if (shared.sources[name] !== shot.sources[name])
      return {
        ...common,
        eligible: false,
        reason: "shot changes shared bake input",
      };
    return { ...common, ...decision };
  });
  const materials = Object.entries(s.materials)
    .map(([name, details]) => ({
      name,
      ...details,
      users: s.objects
        .filter((o) => o.materials.includes(name))
        .map((o) => o.name),
    }))
    .sort((a, b) => b.nodes - a.nodes);
  const meshes = s.objects
    .filter((o) => !!o.triangles)
    .sort((a, b) => b.triangles! - a.triangles!);
  const strands = s.objects
    .filter((o) => !!o.strands)
    .sort((a, b) => b.points! - a.points!);
  return {
    triangles: meshes.reduce((sum, o) => sum + o.triangles!, 0),
    meshes,
    strands,
    materials,
    baking: eligibility,
  };
}

export function inspectFrame(
  s: SceneSnapshot,
  request: Analysis,
  base: Nodes,
  nodes: Nodes,
  parts: Record<string, string[]>,
) {
  if (request.kind === "profile") return profile(s, base, nodes, parts);
  const { object, at, region, ray } = request;
  const names = object ? [object] : [...new Set(s.objects.map((o) => o.name))];
  const objects = names.map((name) => ({
    name,
    bounds: s.bbox(name),
    screen: s.active ? s.screenBounds(name) : undefined,
  }));
  const view = s.active ? s.view() : undefined;
  return {
    camera: view && {
      name: s.active,
      position: view.position.toArray(),
      direction: view.forward.toArray(),
      ...view.info,
    },
    objects,
    at: at ? s.at(...at) : undefined,
    region: region ? s.region(...region) : undefined,
    ray: ray
      ? s.raycast([ray[0], ray[1], ray[2]], [ray[3], ray[4], ray[5]])
      : undefined,
  };
}
