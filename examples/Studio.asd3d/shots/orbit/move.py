from asd3d import module, shot
from math import cos, sin, radians
import bpy

scene = bpy.context.scene
camera = scene.camera
start = radians(shot["params"]["startAngle"])
end = radians(shot["params"]["endAngle"])
for frame in range(scene.frame_start, scene.frame_end+1):
    t = (frame - scene.frame_start) / max(1, scene.frame_end - scene.frame_start)
    angle = start + (end - start) * t*t*(3 - 2*t)
    module("studio").aim(camera, (10*sin(angle), -10*cos(angle), 3.1 + 1.5*t), (0, -0.18, 1.10))
    camera.keyframe_insert(data_path="location", frame=frame)
    camera.keyframe_insert(data_path="rotation_euler", frame=frame)
