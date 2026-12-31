import bpy
from math import pi

scene = bpy.context.scene
ring = scene.objects["Ring"]
for frame, angle in [(scene.frame_start, 0), (scene.frame_end, pi)]:
    ring.rotation_euler.z = angle
    ring.keyframe_insert(data_path="rotation_euler", frame=frame)
