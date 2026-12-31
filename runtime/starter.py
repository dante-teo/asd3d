"""Replace this setup with your own bpy scene. Units are meters."""
import bpy
from mathutils import Vector

scene = bpy.context.scene
scene.world = bpy.data.worlds.new("Sky")
scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.34, 0.27, 0.24, 1)


def material(name, color):
    mat = bpy.data.materials.new(name)
    shader = mat.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = 0.24
    return mat


bpy.ops.mesh.primitive_plane_add(size=100)
bpy.context.object.data.materials.append(material("Clay", (0.53, 0.16, 0.08)))
bpy.ops.mesh.primitive_torus_add(major_segments=96, minor_segments=48,
                                major_radius=0.72, minor_radius=0.27,
                                location=(0, 0, 0.99), rotation=(1.5708, 0, 0))
ring = bpy.context.object
ring.name = "Ring"
ring.data.materials.append(material("Porcelain", (0.87, 0.8, 0.61)))
bpy.ops.object.shade_smooth()

bpy.ops.object.light_add(type="AREA", location=(-3, -2, 5))
key = bpy.context.object
key.data.energy, key.data.size = 600, 3
key.rotation_euler = (-key.location).to_track_quat("-Z", "Y").to_euler()
bpy.ops.object.camera_add(location=(3.8, -5.6, 2.5))
scene.camera = bpy.context.object
scene.camera.rotation_euler = (Vector((0, 0, 1)) - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
