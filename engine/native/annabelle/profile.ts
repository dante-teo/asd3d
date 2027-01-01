// SPDX-License-Identifier: GPL-3.0-or-later
import { edits } from "../edits.ts";
// Optional diagnostics. "buffers" observes the real submission stream.
// "stages" introduces extra boundaries for attribution, never for benchmarks.
const markers: Record<string, [string, string, number?][]> = {
  instance: [
    ["    samples_in_flight->begin_work();", "throttle", 2],
    ["    this->render_sample();", "sync", 2],
    ["    capture_view.render_world();", "probes", 2],
    ["    samples_in_flight->end_work();", "submit", 2],
    ["  this->film.cryptomatte_sort();", "readback"],
  ],
  view: [
    ["  inst_.shadows.set_view(render_view_, extent_);", "setup"],
    [
      "  inst_.pipelines.background.render(render_view_, combined_fb_);",
      "background",
    ],
    [
      "  gpu::Texture *combined_final_tx = render_postfx(rbufs.combined_tx);",
      "postfx",
    ],
    ["  inst_.film.accumulate(jitter_view_, combined_final_tx);", "film"],
  ],
  pipeline: [
    ["  GPU_framebuffer_clear_stencil(prepass_fb, 0xFFu);", "prepass"],
    ["  inst_.shadows.render(render_view, extent);", "shadows"],
    ["  inst_.manager->submit(gbuffer_ps_, render_view);", "gbuffer"],
    ["    indirect_result_ = inst_.raytracing.render(", "screen"],
    ["  fused_sample_ = fuse_ && cache_ready_;", "lighting"],
    ['    PassSimple trace("Annabelle.Transport");', "transport"],
    ['    PassSimple filter("Annabelle.Reconstruct");', "filter"],
    ["  radiance_feedback_tx_ = rt_buffer.feedback_ensure", "combine"],
  ],
  shadow: [
    [
      "      GPU_uniformbuf_clear_to_zero(shadow_multi_view_.matrices_ubo_get());",
      "pages",
    ],
    ["      GPU_framebuffer_bind(render_fb_);", "casters"],
  ],
};

export function profile(file: string, source: string) {
  const stage = markers[file.match(/eevee_(\w+)\.cc$/)?.[1] ?? ""];
  if (!stage) return source;
  // Some instance anchors also occur in other render paths. Instrument
  // the first occurrence only and flag changes to that assumption.
  for (const [anchor, label, count = 1] of stage) {
    if (source.split(anchor).length - 1 !== count)
      throw Error("Unexpected stage count for " + label);
    source = source.replace(
      anchor,
      anchor.match(/^ */)![0] + 'asd_stage("' + label + '");\n' + anchor,
    );
  }
  return 'extern "C" void asd_stage(const char *);\n' + source;
}

export function metal(source: string) {
  return edits(source, [
    [
      "#include <fstream>",
      `#include <fstream>
#include "GPU_state.hh"
#include <chrono>
static const char *asd_profile = getenv("ASD3D_GPU_PROFILE");
static thread_local const char *asd_label = "init";
extern "C" void asd_stage(const char *label)
{
  if (!asd_profile) return;
  using Clock = std::chrono::steady_clock;
  static thread_local auto start = Clock::now();
  if (strcmp(asd_profile, "stages") == 0) blender::GPU_finish();
  const auto now = Clock::now();
  fprintf(stderr, "ASD_CPU %s %.6f\\n", asd_label,
          std::chrono::duration<double, std::milli>(now - start).count());
  start = now;
  asd_label = label;
}`,
    ],
    [
      "  [active_command_buffer_ commit];",
      `  if (asd_profile) {
    const char *label = asd_label;
    [active_command_buffer_ addCompletedHandler:^(id<MTLCommandBuffer> cb) {
      fprintf(stderr, "ASD_GPU %s %.9f %.9f\\n", label, cb.GPUStartTime, cb.GPUEndTime);
    }];
  }
  [active_command_buffer_ commit];`,
    ],
  ]);
}
