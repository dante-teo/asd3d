"""Reusable studio lighting and camera placement."""
from mathutils import Vector
import bpy


def aim(obj, position, target):
    obj.location = position
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def softbox(position, size, power, color):
    bpy.ops.object.light_add(type="AREA")
    light = bpy.context.object
    light.data.energy = power
    light.data.shape = "RECTANGLE"
    light.data.size, light.data.size_y = size
    light.data.color = color
    aim(light, position, (0, 0, 1))
