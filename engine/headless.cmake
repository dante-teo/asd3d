# Applied after Blender's blender_headless.cmake. Keep Cycles, Metal,
# Python, geometry, physics and denoising. Encoding is a separate process.
foreach(feature
    BLENDER_THUMBNAILER INTERNATIONAL INPUT_IME XR_OPENXR
    OPENTIMELINEIO HYDRA USD MATERIALX CYCLES_OSL
    FREESTYLE LIBMV RUBBERBAND)
  set(WITH_${feature} OFF CACHE BOOL "" FORCE)
endforeach()
set(WITH_CYCLES_DEVICE_METAL ON CACHE BOOL "" FORCE)
set(WITH_PYTHON_SECURITY ON CACHE BOOL "" FORCE)
set(WITH_INSTALL_COPYRIGHT ON CACHE BOOL "" FORCE)
