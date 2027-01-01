// SPDX-License-Identifier: GPL-3.0-or-later
import { edits } from "../edits.ts";

// These two shaders are consumed unchanged. Our scheduling and SIMD
// optimizations depend on behavior outside the patched source files.
export function checkShadowShaders(finalize: string, usage: string) {
  if (
    !/int view_index = atomicAdd\(srt\.statistics_buf\.view_needed_count, 1\);\s*if \(view_index < SHADOW_VIEW_MAX\)/.test(
      finalize,
    )
  )
    throw Error(
      "Review eevee_shadow_tilemap_finalize.bsl.hh: count overflow views before clipping",
    );
  if (
    usage.match(/\batomicOr\s*\(/g)?.length !== 1 ||
    !usage.includes("atomicOr(tiles.tiles_buf[index], uint(SHADOW_IS_USED));")
  )
    throw Error(
      "Review eevee_shadow_tag_usage.bsl.hh: SIMD coalescing assumes a single uniform bit",
    );
}

export function shadow(s: string) {
  // The finalizer counts all requested views even when the view buffer fills.
  // Read that count once, before encoding potentially empty caster draws.
  const start = s.indexOf("  int max_updated_view_count =");
  const end = s.indexOf("    ShadowStatistics stats =", start);
  const count = s.indexOf("    needed_views_ = stats.view_needed_count;", end);
  const next = s.indexOf("int ShadowModule::max_view_per_tilemap()", count);
  if (start < 0 || end < start || count < end || next < count)
    throw Error("Shadow statistics hook moved");
  const implementation =
    s.slice(0, start) +
    `  // Cubemap levels include both zero and SHADOW_TILEMAP_LOD.
  if (tilemap_pool.tilemaps_data.size() * (SHADOW_TILEMAP_LOD + 1) <= SHADOW_VIEW_MAX) {
    return true;
  }
  if (loop_count == 1) {
    statistics_buf_.current().read();
` +
    s.slice(end, count) +
    `    needed_views_ = stats.view_needed_count;
    if (getenv("ASD3D_GPU_PROFILE")) {
      fprintf(stderr, "ASD_VIEW %d %d %d\\n", int(tilemap_pool.tilemaps_data.size()),
              needed_views_, stats.page_used_count);
    }
  }
  return needed_views_ <= loop_count * SHADOW_VIEW_MAX;
}

` +
    s.slice(next);
  return edits(implementation, [
    [
      "  needed_views_ = 0;\n  int loop_count = 0;",
      `  // Unknown until the first statistics read. Small batches never need a read.
  needed_views_ = -1;
  int loop_count = 0;
  bool finished;`,
    ],
    [
      `      shadow_multi_view_.compute_procedural_bounds();

      statistics_buf_.current().async_flush_to_host();`,
      `      statistics_buf_.current().async_flush_to_host();
      finished = shadow_update_finished(loop_count + 1);
      if (needed_views_ == 0) {
        GPU_memory_barrier(GPU_BARRIER_SHADER_IMAGE_ACCESS | GPU_BARRIER_TEXTURE_FETCH);
        GPU_debug_group_end();
        break;
      }
      shadow_multi_view_.compute_procedural_bounds();`,
    ],
    ["} while (!shadow_update_finished(loop_count));", "} while (!finished);"],
  ]);
}
