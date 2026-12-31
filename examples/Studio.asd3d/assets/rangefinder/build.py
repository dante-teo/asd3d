"""A small 35 mm camera, modeled entirely in bpy."""
import bpy
from math import cos, pi, sin


def finish(name, color, metal=0, roughness=0.32):
    mat = bpy.data.materials.new(name)
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def part(name, mat, bevel):
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    if bevel:
        edge = obj.modifiers.new("Edge radius", "BEVEL")
        edge.width, edge.segments = bevel, 5
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    return obj


def block(name, location, size, material, bevel=0.04):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return part(name, material, bevel)


def dial(name, location, radius, depth, material, upright=False):
    rotation = (0, 0, 0) if upright else (pi/2, 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=radius, depth=depth,
                                       location=location, rotation=rotation)
    return part(name, material, min(0.018, depth/4))


def build():
    brass = finish("Champagne", (0.83, 0.54, 0.22), 0.82, 0.23)
    cream = finish("Enamel", (0.92, 0.82, 0.62), 0.28)
    teal = finish("Pine", (0.012, 0.125, 0.116), 0.08, 0.47)
    black = finish("Graphite", (0.018, 0.023, 0.025), 0.65)
    ink = finish("Ink", (0.002, 0.004, 0.009))
    glass = finish("Coated glass", (0.012, 0.043, 0.078), 0.55, 0.085)
    red = finish("Vermilion", (0.85, 0.042, 0.009), 0.18)

    block("Chassis", (0, 0, 1.12), (3.64, 1.08, 2.24), cream, 0.19)
    block("Wrap", (0, 0, 0.95), (3.67, 1.11, 1.55), teal, 0.135)
    block("Seam", (0, 0, 1.69), (3.65, 1.09, 0.055), brass, 0.027)
    block("Grip", (-1.47, -0.51, 0.95), (0.54, 0.36, 1.43), teal, 0.16)
    block("Grip inlay", (-1.47, -0.692, 0.95), (0.036, 0.015, 1.06), brass, 0.007)
    block("Finder bezel", (1.2, -0.555, 1.955), (0.80, 0.094, 0.375), black, 0.045)
    block("Finder", (1.2, -0.61, 1.955), (0.68, 0.025, 0.27), glass, 0.012)
    dial("Sensor", (0.54, -0.57, 1.955), 0.12, 0.08, brass)
    dial("Sensor glass", (0.54, -0.62, 1.955), 0.088, 0.036, glass)
    dial("Indicator", (1.42, -0.566, 1.40), 0.078, 0.04, red)

    for x, radius in [(-1.18, 0.38), (1.12, 0.32), (-0.43, 0.16)]:
        dial("Dial base", (x, 0, 2.25), radius, 0.08, black, True)
        dial("Dial", (x, 0, 2.34), radius*0.95, 0.16, brass, True)
        dial("Dial cap", (x, 0, 2.42), radius*0.78, 0.03, red if x == -0.43 else cream, True)

    for distance, radius, depth, material in [
        (0.60, 0.91, 0.18, brass), (0.74, 0.86, 0.24, black),
        (0.87, 0.84, 0.05, brass), (1.04, 0.78, 0.31, black),
        (1.21, 0.79, 0.045, brass), (1.25, 0.76, 0.07, black),
        (1.285, 0.61, 0.036, ink), (1.302, 0.53, 0.03, brass),
        (1.325, 0.50, 0.044, ink), (1.345, 0.405, 0.03, glass),
    ]:
        dial("Lens barrel", (0.02, -distance, 1.035), radius, depth, material)
    for i in range(64):
        angle = i * pi / 32
        location = (0.02 + 0.785*cos(angle), -1.04, 1.035 + 0.785*sin(angle))
        ridge = block("Focus ring", location, (0.05, 0.255, 0.035), black, 0.008)
        ridge.rotation_euler.y = -angle
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48, location=(0.02, -1.345, 1.035))
    part("Lens", glass, 0).scale = (0.385, 0.135, 0.385)
    bpy.ops.object.shade_smooth()

    bpy.ops.object.text_add(location=(-1.49, -0.547, 1.94), rotation=(pi/2, 0, 0))
    lettering = part("Model", black, 0).data
    lettering.body, lettering.size, lettering.extrude = "F I E L D   3 5", 0.215, 0.004
    lettering.align_y = "CENTER"
