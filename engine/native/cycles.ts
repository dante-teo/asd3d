// SPDX-License-Identifier: GPL-3.0-or-later
import { join } from "node:path";
import { edits } from "./edits.ts";

type Patch = (path: string, edit: (source: string) => string) => void;

// Both comparison builds observe the same post-render float buffer.
export function cyclesBuild(mode?: string) {
  if (mode && mode !== "reference" && mode !== "candidate")
    throw Error("Expected ASD3D_CYCLES_VALIDATION=reference|candidate");
  return {
    optimize: mode !== "reference",
    capture: mode
      ? '\n#include "' + join(import.meta.dir, "cycles-capture.inc") + '"'
      : "",
  };
}

type Edit = (file: string, ...changes: [string, string][]) => void;

export function cycles(patch: Patch) {
  const edit: Edit = (file, ...changes) =>
    patch("intern/cycles/" + file, (s) => edits(s, changes));

  metalDevice(edit);
  pathQueues(edit);
  filmOutput(edit);
}

function metalDevice(edit: Edit) {
  // Compiler work and pipeline consumers have different wake conditions.
  // Never let an idle consumer steal the notify_one for a compiler thread.
  edit(
    "device/metal/kernel.mm",
    [
      "std::condition_variable cond_var;",
      "std::condition_variable cond_var, pipeline_ready;",
    ],
    [
      "collection.push_back(std::move(pipeline));",
      `collection.push_back(std::move(pipeline));
      pipeline_ready.notify_all();`,
    ],
    [
      `            best_match = candidate.get();
          }
        }
      }
    }

    if (best_match) {`,
      `            best_match = candidate.get();
          }
        }
      }
      if (!best_match) {
        /* Recheck shutdown and device errors even without a successful compile. */
        pipeline_ready.wait_for(lock, std::chrono::milliseconds(100));
      }
    }

    if (best_match) {`,
    ],
    [
      `
    /* Spin until a matching kernel is loaded, or we're shutting down. */
    std::this_thread::sleep_for(std::chrono::milliseconds(100));`,
      "",
    ],
  );

  // zero_to_device overwrites the complete allocation. Preserve the host
  // pointer handoff, but avoid reading a full frame of uninitialized data.
  edit("device/metal/device_impl.h", [
    "MetalMem *generic_alloc(device_memory &mem);",
    "MetalMem *generic_alloc(device_memory &mem, bool copy_host = true);",
  ]);
  edit(
    "device/metal/device_impl.mm",
    [
      "MetalDevice::generic_alloc(device_memory &mem)",
      "MetalDevice::generic_alloc(device_memory &mem, const bool copy_host)",
    ],
    [
      "        memcpy(mmem->hostPtr, mem.host_pointer, size);",
      `        if (copy_host) {
          memcpy(mmem->hostPtr, mem.host_pointer, size);
        }`,
    ],
  );

  // Wait on the same GPU event. The native blocking wait is available since
  // macOS 12, earlier than Cycles' minimum version for Apple GPUs.
  edit(
    "device/metal/queue.h",
    [
      `  API_AVAILABLE(macos(10.14), ios(14.0))
  MTLSharedEventListener *shared_event_listener_ = nil;
`,
      "",
    ],
    [
      `  dispatch_queue_t event_queue_;
  dispatch_semaphore_t wait_semaphore_;
`,
      "",
    ],
  );
  edit(
    "device/metal/queue.mm",
    [
      `    if (mem.device_pointer == 0) {
      metal_device_->mem_alloc(mem);
    }

    /* Zero memory on device. */`,
      `    if (mem.device_pointer == 0 && !metal_device_->generic_alloc(mem, false)) {
      return;
    }

    /* Zero memory on device. */`,
    ],
    [
      `    /* Shareable event listener */
    event_queue_ = dispatch_queue_create("com.cycles.metal.event_queue", nullptr);
    shared_event_listener_ = [[MTLSharedEventListener alloc] initWithDispatchQueue:event_queue_];

    wait_semaphore_ = dispatch_semaphore_create(0);

`,
      "",
    ],
    ["  [shared_event_listener_ release];\n", ""],
    [
      `      __block dispatch_semaphore_t block_sema = wait_semaphore_;
      [shared_event_ notifyListener:shared_event_listener_
                            atValue:shared_event_id_
                              block:^(id<MTLSharedEvent> /*sharedEvent*/, uint64_t /*value*/) {
                                dispatch_semaphore_signal(block_sema);
                              }];

`,
      "",
    ],
    [
      "dispatch_semaphore_wait(wait_semaphore_, DISPATCH_TIME_FOREVER);",
      `/* A failed command buffer may never signal. A timeout is not completion. */
      if (![shared_event_ waitUntilSignaledValue:shared_event_id_ timeoutMS:1000]) {
        [mtlCommandBuffer_ waitUntilCompleted];
        if (mtlCommandBuffer_.status != MTLCommandBufferStatusCompleted) {
          metal_device_->set_error("Metal command buffer failed before its shared event");
        }
      }`,
    ],
    // The error handler needs only the pipeline type, not the owning pipeline.
    [
      "[mtlCommandBuffer_ addCompletedHandler:",
      `const MetalPipelineType pso_type = active_pipeline.pso_type;
    [mtlCommandBuffer_ addCompletedHandler:`,
    ],
    [
      "kernel_type_as_string(active_pipeline.pso_type)",
      "kernel_type_as_string(pso_type)",
    ],
    // parallel_active_index.h stores one offset per SIMD group plus one
    // shared base. Use the actual pipeline width, including partial groups.
    [
      "shared_mem_bytes = (int)round_up((num_threads_per_block + 1) * sizeof(int), 16);",
      `{
          const int width = int(active_pipeline.pipeline.threadExecutionWidth);
          const int groups = divide_up(num_threads_per_block, width);
          shared_mem_bytes = (int)round_up((groups + 1) * sizeof(int), 16);
        }`,
    ],
  );
}

function pathQueues(edit: Edit) {
  // A queue index is always produced on the device before consumption.
  // No CPU staging allocation, upload, or initial clear is needed.
  edit("integrator/path_trace_work_gpu.h", [
    "  device_vector<int> queued_paths_;",
    "  device_only_memory<int> queued_paths_;",
  ]);
  const sort = (pass: string) =>
    `queue_->enqueue(DEVICE_KERNEL_INTEGRATOR_SORT_${pass}_PASS,
                    GPU_PARALLEL_SORT_BLOCK_SIZE * num_sort_partitions_,
                    args);`;
  edit(
    "integrator/path_trace_work_gpu.cpp",
    [
      'queued_paths_(device, "queued_paths", MEM_READ_WRITE, MEM_FLAG_NO_HOST_FALLBACK)',
      'queued_paths_(device, "queued_paths")',
    ],
    [
      `  if (queued_paths_.size() != max_num_paths_) {
    queued_paths_.alloc(max_num_paths_);
    /* TODO: this could be skip if we had a function to just allocate on device. */
    queued_paths_.zero_to_device();
  }`,
      "  queued_paths_.alloc_to_device(max_num_paths_);",
    ],
    // The prefix of partitions is self-contained. Empty trailing partitions
    // contribute no offsets and neither kernel needs to visit them.
    [
      `${sort("BUCKET")}
    ${sort("WRITE")}`,
      `const int partitions = min(num_sort_partitions_, int(divide_up(work_size, partition_size)));
    const int threads = GPU_PARALLEL_SORT_BLOCK_SIZE * partitions;
    queue_->enqueue(DEVICE_KERNEL_INTEGRATOR_SORT_BUCKET_PASS, threads, args);
    queue_->enqueue(DEVICE_KERNEL_INTEGRATOR_SORT_WRITE_PASS, threads, args);`,
    ],
    // The scalar belongs to this work queue. Its last user completed in
    // update_queue_counter_and_cache or compact_paths. Keep both ordered
    // GPU resets inside compact_paths where a dispatch is still pending.
    [
      `  queue_->zero_to_device(num_queued_paths_);
  queue_->enqueue(kernel, work_size, args);`,
      `  if (device_->info.type == DEVICE_METAL && num_queued_paths_.shared_pointer &&
      num_queued_paths_.shared_pointer == num_queued_paths_.data()) {
    num_queued_paths_.data()[0] = 0;
  }
  else {
    queue_->zero_to_device(num_queued_paths_);
  }
  queue_->enqueue(kernel, work_size, args);`,
    ],
    [
      "    bool finished;\n    if (enqueue_work_tiles(finished))",
      "    bool finished = false;\n    if (enqueue_work_tiles(finished))",
    ],
    // Once the last tiles have been scheduled the original loop keeps
    // scanning the high-water mark until even the last path terminates.
    [
      `  /* Schedule kernel with maximum number of queued items. */`,
      `  /* Repack very sparse main waves with the existing lossless state mover.
   * Exclude split paths and MNEE's coupled main/shadow slots. */
  if (device_->info.type == DEVICE_METAL &&
      kernel == DEVICE_KERNEL_INTEGRATOR_INTERSECT_CLOSEST &&
      num_sort_partitions_ > 1 && queue_->supports_local_atomic_sort() &&
      max_active_main_path_index_ >= 65536 && !has_shadow_catcher() &&
      !(device_scene_->data.kernel_features & KERNEL_FEATURE_MNEE))
  {
    const int live = num_active_main_paths_paths();
    if (live > 0 && live <= max_active_main_path_index_ / 16) {
      compact_main_paths(live);
    }
  }

  /* Schedule kernel with maximum number of queued items. */`,
    ],
  );
}

function filmOutput(edit: Edit) {
  // Keep OIDN, its inputs and its exact per-pixel scale and alpha logic.
  // As in PassAccessorCPU each row has an independent destination.
  edit(
    "integrator/denoiser_oidn.cpp",
    ['#include "util/log.h"', '#include "util/log.h"\n#include "util/tbb.h"'],
    [
      `    for (int y = 0; y < height; ++y) {
      float *buffer_row = buffer_data + buffer_offset + y * row_stride;
      for (int x = 0; x < width; ++x) {
        float *buffer_pixel = buffer_row + x * pass_stride;
        float *denoised_pixel = buffer_pixel + oidn_output_pass.offset;`,
      `    parallel_for(int64_t(0), height, [&](int64_t y) {
      float *buffer_row = buffer_data + buffer_offset + y * row_stride;
      for (int x = 0; x < width; ++x) {
        float *buffer_pixel = buffer_row + x * pass_stride;
        float *denoised_pixel = buffer_pixel + oidn_output_pass.offset;`,
    ],
    [
      `    }
  }

  bool is_pass_scale_needed(OIDNPass &oidn_pass) const`,
      `    });
  }

  bool is_pass_scale_needed(OIDNPass &oidn_pass) const`,
    ],
  );

  // Preserve the original scratch path for partial, multichannel and extra
  // passes. A sole full-size Combined pass already owns its destination.
  const scratch =
    "  vector<float> pixels(static_cast<size_t>(tile.size.x) * tile.size.y * 4);";
  edit("blender/output_driver.cpp", [
    scratch,
    `  if (b_rlay->passes.is_single() && tile.size == tile.full_size) {
    blender::RenderPass &pass = *b_rlay->passes.first();
    if (pass.channels == 4 && strcmp(pass.name, "Combined") == 0 &&
        pass.rectx == tile.size.x && pass.recty == tile.size.y &&
        pass.ibuf && pass.ibuf->float_data())
    {
      float *rect = pass.ibuf->float_data_for_write();
      if (!tile.get_pass_pixels(pass.name, pass.channels, rect)) {
        memset(rect, 0, size_t(pass.rectx) * pass.recty * 4 * sizeof(float));
      }
      RE_engine_end_result(&b_engine_, b_rr, false, false, true);
      return;
    }
  }

${scratch}`,
  ]);
}
