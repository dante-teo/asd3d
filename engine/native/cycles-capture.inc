// SPDX-License-Identifier: GPL-3.0-or-later
// Test builds only. Capture full-resolution scene-linear floats before file conversion.
// The checker requires one complete, fresh RGBA file per frame.
if (const char *folder = getenv("ASD3D_CYCLES_FLOAT_DIR")) {
  const std::string path = std::string(folder) + "/" + std::to_string(frame) + ".rgba32f";
  RenderResult *result = RE_AcquireResultRead(re);
  bool saved = false;
  if (result && result->layers.is_single()) {
    RenderLayer *layer = result->layers.first();
    RenderPass *pass = RE_pass_find_by_name(layer, "Combined", nullptr);
    if (pass && pass->channels == 4 && pass->ibuf && pass->ibuf->float_data()) {
      if (FILE *file = fopen(path.c_str(), "wbx")) {
        const size_t count = size_t(pass->rectx) * pass->recty * 4;
        const size_t written = fwrite(pass->ibuf->float_data(), sizeof(float), count, file);
        saved = fclose(file) == 0 && written == count;
      }
    }
  }
  RE_ReleaseResult(re);
  if (!saved) {
    BKE_report(re->reports, RPT_ERROR, "Failed to capture a fresh Combined pass");
    G.is_break = true;
  }
  if (getenv("ASD3D_TRACE")) {
    using Ms = std::chrono::duration<double, std::milli>;
    printf("\nASD3D_CAPTURE %d %.3f\n", frame, Ms(std::chrono::steady_clock::now() - rendered).count());
  }
}
const auto save_begin = std::chrono::steady_clock::now();
