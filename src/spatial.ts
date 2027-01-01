import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix3,
  Matrix4,
  Ray,
  Vector3,
} from "three";
import { MeshBVH } from "three-mesh-bvh";
import type {
  Bounds,
  Hit,
  Projection,
  ScreenBounds,
  Spatial,
  SpatialObject,
  Vec,
} from "../runtime/asd3d.ts";

export type CameraInfo = {
  ortho: boolean;
  panorama: boolean;
  lens: number;
  near: number;
  far: number;
  plane: [number, number, number, number];
  focus: number;
  fstop: number;
};
type Item = SpatialObject & {
  bounds?: [Vec, Vec];
  offset?: number;
  matrix: number[];
  camera?: CameraInfo;
};
export type Snapshot = {
  width: number;
  height: number;
  active: string;
  materials: Record<string, { nodes: number; images: number }>;
  objects: Item[];
};

const vector = (v: Vec) => new Vector3(...v);
const identity = new Matrix4();

function tree(g: BufferGeometry) {
  // Indirect mode leaves the index buffer in the original triangle order.
  return (g.boundsTree ??= new MeshBVH(g, { indirect: true })) as MeshBVH;
}

class Part {
  readonly world: Matrix4;
  readonly inverse: Matrix4;
  readonly box = new Box3();
  private transformed?: BufferGeometry;

  constructor(
    readonly item: Item,
    readonly mesh?: BufferGeometry,
  ) {
    this.world = new Matrix4().fromArray(item.matrix);
    if (item.camera)
      this.world
        .extractRotation(this.world)
        .setPosition(new Vector3().fromArray(item.matrix, 12));
    this.inverse = this.world.clone().invert();
    if (item.bounds) {
      this.box
        .set(vector(item.bounds[0]), vector(item.bounds[1]))
        .applyMatrix4(this.world);
    } else if (mesh) {
      this.eachPoint((p) => this.box.expandByPoint(p));
    }
  }

  eachPoint(visit: (p: Vector3) => void) {
    const point = new Vector3();
    if (this.mesh) {
      const attr = this.mesh.getAttribute("position");
      for (let i = 0; i < attr.count; i++)
        visit(point.fromBufferAttribute(attr, i).applyMatrix4(this.world));
    } else if (!this.box.isEmpty()) {
      const { min, max } = this.box;
      for (const x of [min.x, max.x])
        for (const y of [min.y, max.y])
          for (const z of [min.z, max.z]) visit(point.set(x, y, z));
    }
  }

  // Exact world-space distances require the full transform, including
  // non-uniform parent scale. Build this second tree only for distance tests.
  worldMesh() {
    if (!this.transformed) {
      const g = this.mesh!.clone().applyMatrix4(this.world);
      tree(g);
      this.transformed = g;
    }
    return this.transformed;
  }

  hit(ray: Ray, near: number, far: number): Hit | null {
    if (!this.item.triangles || !this.mesh || !ray.intersectsBox(this.box))
      return null;
    const local = ray.clone().applyMatrix4(this.inverse);
    const scale = ray.direction
      .clone()
      .applyMatrix3(new Matrix3().setFromMatrix4(this.inverse))
      .length();
    if (!scale) return null;
    const hit = tree(this.mesh).raycastFirst(
      local,
      DoubleSide,
      near * scale,
      far * scale,
    );
    if (!hit) return null;
    const normal = hit
      .face!.normal.clone()
      .applyNormalMatrix(new Matrix3().getNormalMatrix(this.world));
    return {
      name: this.item.name,
      point: hit.point.applyMatrix4(this.world).toArray(),
      normal: normal.toArray(),
      distance: hit.distance / scale,
    };
  }
}

export class View {
  readonly position: Vector3;
  readonly forward: Vector3;
  readonly info: CameraInfo;
  constructor(
    readonly part: Part,
    readonly width: number,
    readonly height: number,
  ) {
    this.info = part.item.camera!;
    if (this.info.panorama)
      throw Error("Spatial queries need a perspective or orthographic camera");
    this.position = new Vector3().setFromMatrixPosition(part.world);
    this.forward = new Vector3(0, 0, -1).transformDirection(part.world);
  }

  project(p: Vector3): Projection {
    return this.projectLocal(p.applyMatrix4(this.part.inverse));
  }

  private projectLocal(p: Vector3): Projection {
    const {
      plane: [l, r, b, t],
      near,
      far,
      ortho,
    } = this.info;
    const depth = -p.z;
    const factor = ortho ? 1 : near / (depth || Number.EPSILON);
    const x = (this.width * (p.x * factor - l)) / (r - l);
    const y = (this.height * (t - p.y * factor)) / (t - b);
    return {
      x,
      y,
      depth,
      inside:
        depth >= near &&
        depth <= far &&
        x >= 0 &&
        x <= this.width &&
        y >= 0 &&
        y <= this.height,
    };
  }

  // The extrema of depth-clipped triangles are either surviving vertices
  // or intersections of their edges with the two camera planes.
  regionBounds(part: Part) {
    const { near, far } = this.info;
    let left = Infinity,
      right = -Infinity,
      top = Infinity,
      bottom = -Infinity;
    let minDepth = Infinity,
      maxDepth = -Infinity;
    const include = (point: Vector3) => {
      const { x, y } = this.projectLocal(point);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    };
    const corners: Vector3[] = [];
    part.eachPoint((p) => {
      p.applyMatrix4(this.part.inverse);
      if (!part.mesh) corners.push(p.clone());
      const depth = -p.z;
      minDepth = Math.min(minDepth, depth);
      maxDepth = Math.max(maxDepth, depth);
      if (depth >= near && depth <= far) include(p);
    });
    if (maxDepth < near || minDepth > far) return;
    if (minDepth < near || maxDepth > far) {
      const point = new Vector3();
      function edge(a: Vector3, b: Vector3) {
        const low = Math.min(a.z, b.z),
          high = Math.max(a.z, b.z);
        if (low < -near && high > -near)
          include(point.lerpVectors(a, b, (-near - a.z) / (b.z - a.z)));
        if (low < -far && high > -far)
          include(point.lerpVectors(a, b, (-far - a.z) / (b.z - a.z)));
      }
      if (part.mesh) {
        const matrix = new Matrix4().multiplyMatrices(
          this.part.inverse,
          part.world,
        );
        const positions = part.mesh.getAttribute("position");
        const indices = part.mesh.getIndex()!;
        const a = new Vector3(),
          b = new Vector3(),
          c = new Vector3();
        for (let i = 0; i < indices.count; i += 3) {
          a.fromBufferAttribute(positions, indices.getX(i)).applyMatrix4(
            matrix,
          );
          b.fromBufferAttribute(positions, indices.getX(i + 1)).applyMatrix4(
            matrix,
          );
          c.fromBufferAttribute(positions, indices.getX(i + 2)).applyMatrix4(
            matrix,
          );
          edge(a, b);
          edge(b, c);
          edge(c, a);
        }
      } else {
        // eachPoint enumerates box corners in binary XYZ order.
        for (const [i, a] of corners.entries())
          for (const bit of [1, 2, 4])
            if (!(i & bit)) edge(a, corners[i | bit]!);
      }
    }
    if (left !== Infinity) return { left, right, top, bottom };
  }

  pixel(x: number, y: number) {
    const {
      plane: [l, r, b, t],
      near,
      far,
      ortho,
    } = this.info;
    const p = new Vector3(
      l + (x * (r - l)) / this.width,
      t - (y * (t - b)) / this.height,
      -near,
    );
    const origin = ortho
      ? p.clone().setZ(0).applyMatrix4(this.part.world)
      : this.position;
    const direction = ortho
      ? this.forward
      : p.transformDirection(this.part.world);
    const cosine = direction.dot(this.forward);
    return {
      ray: new Ray(origin, direction),
      near: near / cosine,
      far: far / cosine,
    };
  }
}

function geometryHash(item: Item) {
  return new Bun.CryptoHasher("sha256").update(
    JSON.stringify([item.matrix, item.bounds, item.parent]),
  );
}

export class SceneSnapshot implements Spatial {
  readonly width: number;
  readonly height: number;
  readonly active: string;
  readonly objects: readonly SpatialObject[];
  readonly materials: Snapshot["materials"];
  private parts: Part[];
  private byName = new Map<string, Part[]>();
  private views = new Map<string, View>();

  constructor(data: Snapshot, bytes: Buffer) {
    this.width = data.width;
    this.height = data.height;
    this.active = data.active;
    this.materials = data.materials;
    const buffers = new Map<number, BufferGeometry>();
    this.parts = data.objects.map((item) => {
      let mesh: BufferGeometry | undefined;
      if (item.offset !== undefined) {
        mesh = buffers.get(item.offset);
        if (!mesh) {
          const start = item.offset + bytes.byteOffset;
          const positions = new Float32Array(
            bytes.buffer,
            start,
            item.vertices! * 3,
          );
          const indices = new Uint32Array(
            bytes.buffer,
            start + positions.byteLength,
            item.triangles! * 3,
          );
          mesh = new BufferGeometry();
          mesh.setAttribute("position", new BufferAttribute(positions, 3));
          mesh.setIndex(new BufferAttribute(indices, 1));
          buffers.set(item.offset, mesh);
        }
      }
      return new Part(item, mesh);
    });
    this.objects = data.objects.map(
      ({ offset, bounds, matrix, camera, ...summary }) => summary,
    );
    const parents = new Map(this.objects.map((o) => [o.name, o.parent]));
    for (const part of this.parts) {
      const keys = new Set<string>();
      let key = part.item.name;
      while (key && !keys.has(key)) {
        keys.add(key);
        // A baked mesh may no longer have an explicit group parent.
        const dot = key.lastIndexOf(".");
        key = parents.get(key) || (dot < 0 ? "" : key.slice(0, dot));
      }
      for (const name of keys) {
        const group = this.byName.get(name) ?? [];
        group.push(part);
        this.byName.set(name, group);
      }
    }
  }

  // Hash evaluated topology and world transforms without depending on
  // buffer offsets or object creation order.
  evaluated() {
    return this.parts.map(({ item, mesh }) => {
      const hash = geometryHash(item);
      if (mesh) {
        hash.update(mesh.getAttribute("position").array);
        hash.update(mesh.index!.array);
      }
      return { ...item, geometry: hash.digest("hex") };
    });
  }

  private select(name: string) {
    const parts = this.byName.get(name);
    if (!parts) throw Error("Unknown evaluated object: " + name);
    return parts;
  }

  members(name: string) {
    return this.select(name).map((p) => p.item.name);
  }

  localTarget(name: string, world: Vec): Vec {
    const parent = this.select(name).find((p) => p.item.name === name)?.item
      .parent;
    if (!parent) return world;
    const group = this.select(parent).find((p) => p.item.name === parent);
    if (!group) throw Error("Missing camera parent " + parent);
    return vector(world).applyMatrix4(group.inverse).toArray();
  }

  private surfaces(name: string) {
    const parts = this.select(name).filter((p) => p.item.triangles);
    if (!parts.length)
      throw Error(name + ": query requires evaluated triangles");
    return parts;
  }

  bbox(name: string): Bounds {
    const parts = this.select(name);
    const box = new Box3();
    for (const part of parts) box.union(part.box);
    if (box.isEmpty())
      box.expandByPoint(new Vector3().setFromMatrixPosition(parts[0]!.world));
    return {
      min: box.min.toArray(),
      max: box.max.toArray(),
      center: box.getCenter(new Vector3()).toArray(),
      size: box.getSize(new Vector3()).toArray(),
    };
  }

  center(name: string) {
    return this.bbox(name).center;
  }

  within(min: Vec, max: Vec) {
    const box = new Box3(vector(min), vector(max));
    if (box.isEmpty()) throw Error("Invalid spatial query bounds");
    return this.parts
      .filter((p) => box.intersectsBox(p.box))
      .map((p) => p.item.name);
  }

  view(camera = this.active) {
    let view = this.views.get(camera);
    if (!view) {
      const part = this.parts.find(
        (p) => p.item.name === camera && p.item.camera,
      );
      if (!part)
        throw Error("Missing camera: " + (camera || "select an active camera"));
      view = new View(part, this.width, this.height);
      this.views.set(camera, view);
    }
    return view;
  }

  project(point: Vec, camera?: string) {
    return this.view(camera).project(vector(point));
  }

  screenBounds(name: string, camera?: string): ScreenBounds {
    const view = this.view(camera);
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity,
      clipped = false;
    const include = (point: Vector3) => {
      const { x, y, depth } = view.project(point);
      if (depth < view.info.near || depth > view.info.far) clipped = true;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    };
    for (const part of this.select(name)) part.eachPoint(include);
    if (left === Infinity) include(vector(this.center(name)));
    return { left, right, top, bottom, clipped };
  }

  region(x: number, y: number, width: number, height: number, camera?: string) {
    if (!(width > 0 && height > 0)) throw Error("Expected a positive region");
    return this.parts
      .filter((part) => {
        if (part.box.isEmpty()) return false;
        const b = this.view(camera).regionBounds(part);
        return (
          b &&
          b.right >= x &&
          b.left <= x + width &&
          b.bottom >= y &&
          b.top <= y + height
        );
      })
      .map((p) => p.item.name);
  }

  private first(
    { ray, near, far }: { ray: Ray; near: number; far: number },
    parts = this.parts,
  ) {
    let hit: Hit | null = null;
    for (const p of parts) {
      const next = p.hit(ray, near, hit?.distance ?? far);
      if (next && (!hit || next.distance < hit.distance)) hit = next;
    }
    return hit;
  }

  raycast(origin: Vec, direction: Vec, distance = Infinity, subject?: string) {
    const d = vector(direction);
    if (!d.lengthSq() || !(distance > 0))
      throw Error("Expected a direction and positive ray length");
    return this.first(
      { ray: new Ray(vector(origin), d.normalize()), near: 0, far: distance },
      subject ? this.surfaces(subject) : this.parts,
    );
  }

  at(x: number, y: number, camera?: string) {
    return this.first(this.view(camera).pixel(x, y));
  }

  distance(a: string, b: string) {
    const first = this.surfaces(a),
      second = this.surfaces(b);
    if (first.some((p) => second.includes(p)))
      throw Error("Distance subjects share geometry");
    let best = Infinity;
    for (const p of first)
      for (const q of second) {
        const nearest = tree(p.worldMesh()).closestPointToGeometry(
          q.worldMesh(),
          identity,
          undefined,
          undefined,
          1e-9,
          best,
        );
        if (nearest) best = Math.min(best, nearest.distance);
        if (best < 1e-9) return 0;
      }
    if (!Number.isFinite(best))
      throw Error("Could not measure triangle distance");
    return best;
  }

  visibility(name: string, grid = 16, camera?: string) {
    if (!Number.isInteger(grid) || grid < 1 || grid > 256)
      throw Error("Expected a grid size of 1–256");
    const view = this.view(camera);
    const subject = this.surfaces(name);
    const rest = this.parts.filter((p) => !subject.includes(p));
    const b = this.screenBounds(name, camera);
    const blockedBy: Record<string, number> = Object.create(null);
    let visible = 0,
      samples = 0;
    for (let row = 0; row < grid; row++)
      for (let col = 0; col < grid; col++) {
        const x = b.left + ((col + 0.5) / grid) * (b.right - b.left);
        const y = b.top + ((row + 0.5) / grid) * (b.bottom - b.top);
        const query = view.pixel(x, y);
        const hit = this.first(query, subject);
        if (!hit) continue;
        samples++;
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        const blocker = this.first(
          { ...query, far: hit.distance - 1e-6 },
          rest,
        );
        if (blocker)
          blockedBy[blocker.name] = (blockedBy[blocker.name] ?? 0) + 1;
        else visible++;
      }
    for (const key of Object.keys(blockedBy)) blockedBy[key]! /= samples;
    return { visible: samples ? visible / samples : 0, samples, blockedBy };
  }
}

// Smart lighting needs only the native item metadata and a content signature.
// Hash the contiguous float32 positions and uint32 triangles directly, without
// allocating Three meshes, computing bounds, or indexing parent groups.
export function lightingSnapshot(data: Snapshot, bytes: Buffer) {
  const objects = data.objects.map((item) => {
    const hash = geometryHash(item);
    if (item.offset !== undefined) {
      const end = item.offset + 12 * (item.vertices! + item.triangles!);
      if (end > bytes.length) throw Error("Incomplete lighting geometry");
      hash.update(bytes.subarray(item.offset, end));
    }
    return { ...item, geometry: hash.digest("hex") };
  });
  return { objects };
}
