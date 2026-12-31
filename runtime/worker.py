"""One trusted shot per Blender process. Scene and shot files are normal Python."""
import importlib.util
import json
import runpy
import sys
import struct
from pathlib import Path
from types import ModuleType

import bpy

sys.dont_write_bytecode = True
job = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text(encoding="utf-8"))
root = Path(job["root"])
shot = job["shot"]
settings = job["settings"]
work = Path(job["work"])


def resource(ref):
    if ref not in job["paths"]:
        raise KeyError(f"{ref} is not available. Add it to 'uses' in the scene or shot manifest.")
    return root / job["paths"][ref]


def asset(name):
    return resource("asset:" + name)


def module(ref):
    """Import a shared script or procedural asset once per shot."""
    if ":" not in ref:
        ref = "script:" + ref
    path = resource(ref)
    if path.suffix != ".py":
        raise ValueError(f"{ref} is not a Python module")
    name = "_asd3d_" + ref.replace(":", "_")
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(
            name, path, submodule_search_locations=[str(path.parent)]
        )
        obj = importlib.util.module_from_spec(spec)
        sys.modules[name] = obj
        spec.loader.exec_module(obj)
    return sys.modules[name]


def device(scene):
    requested = settings["device"]
    if requested != "cpu" and sys.platform == "darwin":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        try:
            prefs.compute_device_type = "METAL"
            prefs.refresh_devices()
            if any(d.type == "METAL" for d in prefs.devices):
                for d in prefs.devices:
                    d.use = d.type == "METAL"
                scene.cycles.device = "GPU"
                return "metal"
        except (TypeError, RuntimeError):
            if requested == "metal":
                raise
    if requested == "metal":
        raise RuntimeError("Metal unavailable. Try --device cpu or --device auto.")
    scene.cycles.denoising_use_gpu = False
    scene.cycles.device = "CPU"
    return "cpu"


def configure(scene):
    r = scene.render
    r.engine = "CYCLES"
    r.resolution_percentage = 100
    r.resolution_x, r.resolution_y = settings["width"], settings["height"]
    r.fps, r.fps_base = settings["fps"], 1.0
    scene.cycles.samples = settings["samples"]
    if shot["type"] == "video":
        scene.frame_start, scene.frame_end = shot["start"], shot["end"]


def prepare():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.context.preferences.filepaths.use_auto_save_temporary_files = False

    api = ModuleType("asd3d")
    api.root, api.shot, api.settings = root, shot.copy(), settings.copy()
    api.asset, api.module = asset, module
    sys.modules["asd3d"] = api
    sys.path.insert(0, str(root))

    for entry in job["scripts"]:
        configure(bpy.context.scene)
        runpy.run_path(str(root / entry), run_name="__main__")

    scene = bpy.context.scene
    configure(scene)
    if "camera" in shot:
        camera = scene.objects.get(shot["camera"])
        if not camera or camera.type != "CAMERA":
            raise ValueError(f"Unknown camera: {shot['camera']}")
        # Frame changes otherwise switch cameras at bound timeline markers.
        for marker in scene.timeline_markers:
            if marker.camera:
                marker.camera = None
        scene.camera = camera
    if not scene.camera:
        cameras = [o for o in scene.objects if o.type == "CAMERA"]
        if len(cameras) != 1:
            raise ValueError("Set scene.camera or specify 'camera' in shot.json")
        scene.camera = cameras[0]

    r = scene.render
    # Cycles supports Metal compute without a window. Blender's GPU
    # compositor needs an off-screen graphics context absent in WITH_HEADLESS.
    r.compositor_device = "CPU"
    r.compositor_denoise_device = "CPU"
    r.use_sequencer = False
    r.use_border = False
    r.use_multiview = False
    r.use_file_extension = False
    r.use_persistent_data = job["end"] > job["start"]
    fmt = job["format"]
    r.image_settings.file_format = {"png": "PNG", "jpg": "JPEG", "exr": "OPEN_EXR"}[fmt]
    r.image_settings.color_mode = "RGBA" if fmt != "jpg" and r.film_transparent and not job["video"] else "RGB"
    if fmt == "png":
        r.image_settings.color_depth = "8"
        r.image_settings.compression = 15
    elif fmt == "exr":
        r.image_settings.color_depth = "16"
    else:
        r.image_settings.quality = 95
    return scene


def completed_png(path):
    # A partially written or truncated frame must never count as finished.
    if not path.is_file() or path.stat().st_size < 45:
        return False
    with path.open("rb") as file:
        header = file.read(24)
        file.seek(-12, 2)
        return (header.startswith(b"\x89PNG\r\n\x1a\n") and
                header[16:] == struct.pack(">II", settings["width"], settings["height"]) and
                file.read() == b"\x00\x00\x00\x00IEND\xaeB`\x82")


scene = prepare()
active = device(scene)
print(f"ASD3D {shot['id']} | Cycles {active} | {settings['width']}x{settings['height']}", flush=True)
for frame in range(job["start"], job["end"] + 1):
    target = work / f"{frame:07d}.{job['format']}"
    if job["resume"] and completed_png(target):
        continue
    scene.frame_set(frame)
    temp = work / ("render." + job["format"])
    scene.render.filepath = str(temp)
    if "FINISHED" not in bpy.ops.render.render(write_still=True, scene=scene.name):
        raise RuntimeError(f"Render cancelled at frame {frame}")
    temp.replace(target)
    print(f"ASD3D {shot['id']} | frame {frame}/{job['end']}", flush=True)

(work / "done.json").write_text(json.dumps({"device": active, "blender": bpy.app.version_string}))
