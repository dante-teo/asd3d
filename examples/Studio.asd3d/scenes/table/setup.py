from asd3d import module
import bpy

studio = module("studio")
model = module("asset:rangefinder")
scene = bpy.context.scene
scene.world = bpy.data.worlds.new("Studio")
scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.34, 0.30, 0.28, 1)

model.build()
bpy.ops.mesh.primitive_plane_add(size=200)
bpy.context.object.data.materials.append(model.finish("Apricot", (0.65, 0.23, 0.105), roughness=0.61))
studio.softbox((-3.5, -4, 6), (4, 3), 720, (1, 0.9, 0.77))
studio.softbox((4, -1, 4), (1.3, 4), 350, (0.72, 0.86, 1))
studio.softbox((-1, 4, 5), (3, 2), 810, (1, 0.79, 0.59))
bpy.ops.object.camera_add()
scene.camera = bpy.context.object
scene.camera.data.lens = 59
studio.aim(scene.camera, (4.5, -9.2, 4.7), (0, -0.18, 1.10))
