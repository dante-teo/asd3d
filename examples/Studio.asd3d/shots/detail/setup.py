from asd3d import module
import bpy

camera = bpy.context.scene.camera
module("studio").aim(camera, (-1.65, -4.6, 2.5), (-0.42, -1, 1.09))
camera.data.dof.use_dof = True
camera.data.dof.focus_object = bpy.data.objects["Lens"]
camera.data.dof.aperture_fstop = 1.6
