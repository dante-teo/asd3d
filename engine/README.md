# Native engine

TypeScript owns package loading, scene authoring, animation, simulation scheduling and rendering jobs. The engine uses the Blender revision in [upstream.lock.json](upstream.lock.json), [Lumi](lumi.md) for native previews, Cycles, [Annabelle](annabelle.md) and the native Mantaflow kernels. No Python interpreter, bindings, startup scripts or add-ons are loaded.

**Experimental Cycles overlay** — Only candidate validation builds enable this overlay. The latest M1 Max check failed numerical equivalence on the first frame of both test shots. The combined lightmap passed only on retry. See the [validation results](cycles-performance.md#current-validation-status) and [reproduction steps](cycles-performance.md#reproduction) before assessing the overlay.

## Build on Apple silicon

Use Bun, Git, Git LFS, CMake, Ninja, Xcode and its macOS SDK. The first sync downloads the pinned source and large precompiled macOS dependencies. Use a normal developer shell with Metal access for GPU tests.

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor --json
bun run build
bun run compile
```

Set `JOBS` to control build concurrency. The default is seven. The build stages `dist/native/<tag>/` beside the CLI. `bun run engine stage` repeats only staging after a successful build. Keep the complete native directory with the CLI. The standalone executable embeds Bun. FFmpeg with libx264 remains an external dependency for MP4 output.

### Release build caches

Manual Homebrew builds and scheduled tests on main share the same native caches. Each binary key includes the upstream lock, Apple toolchain and SDK, platform, [compiler action](../.github/actions/compile-native/action.yml) and a cache format version. Only an exact component hit skips its build.

| Changed input | Work on a warm runner |
| --- | --- |
| CLI, runtime, docs or project files | Reuse both native components |
| Blender bridge, Lumi, Cycles, node discovery, overlay or headless flags | Rebuild Blender with cached compiler objects |
| Mantaflow sources, headers or generator | Rebuild Mantaflow with its own compiler cache |
| Staging filter | Reapply the filter to cached build outputs |
| Pinned source or Apple toolchain | Rebuild both components |

After a native miss, the workflow restores Git LFS objects by pin and runs `engine sync`. The separate `bun run engine blender` and `bun run engine flow` commands validate the checkout and build only their component. The compiler action saves each component’s ccache objects after compilation. The workflow saves binary outputs only after staging and verification. A previous object cache for the same toolchain and pin can seed a rebuild. See each build step's ccache statistics for measured hits. The normal local `bun run engine build` still runs both builds and stages them together.

Every run stages the runtime from the Blender installation and the Mantaflow library and license, verifies it and builds the current CLI. Manual packaging caches the pinned Git source archive and library revision separately. A source-only miss uses `bun run engine checkout`, which skips the submodule and LFS downloads. Packaging verifies the source digest and extracts Blender notices from that archive. The release tarball, checksums and unpacked CLI checks run on every release.

Keep cache inputs in [build.yml](../.github/workflows/build.yml) aligned with new native dependencies. Bump the base cache version for incompatible changes to the artifact layout.

### If the build rejects the checkout

Before compiling Mantaflow or preparing the overlay, `bun run engine build` checks the pinned Blender and macOS library revisions and rejects staged or unstaged changes to tracked files. Untracked files are ignored by this check.

For `Modified upstream checkout`, inspect both trees with Git LFS on your path.

```sh
source_dir=".build/sources/$(bun -p "require('./engine/upstream.lock.json').tag")"
git -C "$source_dir" status --short --untracked-files=no
git -C "$source_dir/lib/macos_arm64" status --short --untracked-files=no
```

Preserve any local work before cleaning the checkout. Put intentional Blender changes in the [build overlay](native/build.ts). For a revision mismatch, run `bun run engine sync` and check the pin again.

## Reviewing a new engine revision

Run `bun run engine check` to compare the lock with the newest stable upstream tag. Only `bun run engine upgrade` writes a new candidate to `engine/upstream.lock.json`. Both reject moved tags and older versions. Review the overlay against the new source, run sync and build, then rebuild both CLI executables and run the verification steps below. The application version is independent of the engine pin.

### Start with the upstream diff

Compare the candidate with the revision we actually use or last reviewed. This covers skipped releases too. Save the diff summary in the upgrade review with the candidate SHA, promising changes, costs, and the shots that exercise them. Keep the initial review separate from changing the build pin.

The commands below use a disposable Git repository under `.build`. Set `target` to the published tag or full commit. Choose one source block at a time. Comparing the endpoint trees works with shallow fetches and does not require a merge base, a working tree or LFS assets.

```sh
# Blender
repo=https://github.com/blender/blender.git
base=$(bun -p "require('./engine/upstream.lock.json').commit")
review=.build/review-blender

# For Tambora use these three assignments instead
# repo=https://github.com/ZDisket/Tambora.git
# base=833a8b4cbf1f086aac57646111deaba7e10e50c9
# review=.build/review-tambora

: "${target:?Set target to a release tag or full commit first}"
git init --bare -q "$review"
git -C "$review" fetch --depth=1 --no-tags "$repo" "$base" &&
git -C "$review" fetch --depth=1 --no-tags "$repo" "$target" &&
candidate=$(git -C "$review" rev-parse 'FETCH_HEAD^{commit}') &&
echo "$candidate" &&
git -C "$review" diff --stat "$base" "$candidate"
# Inspect selected paths from the summary, for example on Blender
git -C "$review" diff "$base" "$candidate" -- intern/cycles/device/metal
```

| Diff area | Adoption decision |
| --- | --- |
| Blender `intern/cycles/{integrator,kernel,device/metal,scene}` | Prefer taking compatible improvements through the Blender pin. Review affected RNA defaults, passes, denoising, Metal kernels and staging against our Cycles bridge. Check CPU and Metal. |
| Blender `source/blender/draw/engines/eevee`, `gpu/metal`, draw cache and render pipeline | Check for fixes that replace local edits, changes to the assumptions below and new opportunities for Annabelle. Inspect the actual shader and host changes together. |
| Tambora `src/{render,scene,core}` and `shaders/{passes,lib,shared}` | Trace useful changes from scheduling and resource lifetime through the shader. Evaluate the idea separately for Cycles path tracing and Annabelle's raster and secondary lighting passes. Check reuse rights before copying code. |

Record the last reviewed Tambora SHA here after reviewing the complete interval. Keep the historical design citations pinned to what was studied. For a deferred item, save the originating commit and reason so it remains discoverable. A review can end with no code changes.

### Annabelle upgrade checklist

Keep Blender and its Apple libraries pinned together. Treat Tambora as a research reference. Neither a Tambora checkout nor its SDK is needed to build or test ASD3D. The [design notes](annabelle.md#research-and-design-choices) map the reviewed Tambora revision to the corresponding passes.

1. Before changing the lock or the overlay, save a baseline with the commands below. Keep the approved build, source revision, PNGs, manifests and timing receipts together. Use a fresh directory for each trial.
2. For Blender, run `bun run engine upgrade`, then `bun run engine checkout` and `bun run engine overlay`. The last command tries the actual patches in memory against the clean pin, before downloading the Apple libraries or compiling. It checks source anchors and two shadow shader assumptions. It cannot validate GPU execution. Review upstream changes to the areas below even when it passes. Compare the old and new checkouts directly if the shallow clones lack history.
3. Keep headless pruning in [lean.ts](native/lean.ts). Compose edits to shared EEVEE files in its `renderPipeline` function. Keep renderer hooks in [overlay.ts](native/annabelle/overlay.ts), substantive code in the adjacent C++, BSL and Metal files, and profiling in [profile.ts](native/annabelle/profile.ts). Use [edits](native/edits.ts) for exact single replacements. When upstream covers a local change, test removing that change before adapting it.
4. For a Tambora idea, record the commit and relevant source in the design notes. Port one change at a time with the Blender pin held fixed. Check synchronization, precision and history assumptions on Metal. For example, cross-frame lighting reuse must survive cuts, isolated frames and resume. Compare against the approved build before combining changes.
5. Run `bun run engine sync` for a new pin, then `bun run engine build`, `./asd3d doctor --json` and the verification steps below. Check the selected binary and Apple GPU. Repeat the sequence checks with the candidate. Keep the previous build available until regressions are understood.

| Upstream area | What to inspect when it changes |
| --- | --- |
| EEVEE instance, view, shader registry and deferred pipeline | Sync and motion-blur resets, shader group bits, binding slots, G-buffer closures, screen tracing, split radiance and combined-pass eligibility. Check transmission, separate passes and probe baking. |
| Draw cache, mesh position extraction and Metal ray tracing | Position stride, ordered triangle indices, instance masks, buffer ownership and GPU completion before sharing a structure. Compare deformed and isolated frames. |
| Shadow tile finalization, opaque usage and Metal shader translation | Count all requested views before limiting the batch. SIMD coalescing assumes an identical usage bit for a shared tile. Check empty and overflowing batches. |
| Deferred image loading and ImBuf | Decode flags, color space, copy-on-write and teardown. Replacing a same-size texture must change the next frame. |
| Render pipeline, bridge and worker | Time the same native interval, including readback. Keep preparation, saving and publication separate. Check protocol, frame order, camera cuts, resume and persistent versus isolated rendering. |

### Short upgrade comparisons

The [runner](compare-renderers.ts) resolves the Blender pin from each CLI's own checkout. The [budget checker](annabelle-budget.ts) and the three-engine comparison share [receipt and pixel validation](render-receipt.ts). Keep output paths intact when replaying saved measurements. New stills get a checksum after timing ends. Older stills may have no checksum or input hash.

Use the tracked Gallery close-up and Studio orbit. These use the current CLI and require no historical checkout. The dash occupies the unused EEVEE CLI argument. Run the first two commands before upgrading and the next two after staging. Keep the same project files, host, power conditions and settings. Run serially with no other GPU work.

```sh
out=.build/upgrade-01
bun engine/compare-renderers.ts "$out/before/gallery" - examples/Gallery.asd3d close annabelle
bun engine/compare-renderers.ts "$out/before/studio" - examples/Studio.asd3d orbit annabelle

bun engine/compare-renderers.ts "$out/after/gallery" - examples/Gallery.asd3d close annabelle
bun engine/compare-renderers.ts "$out/after/studio" - examples/Studio.asd3d orbit annabelle
for shot in gallery studio; do
  bun engine/annabelle-budget.ts "$out/after/$shot" "$out/before/$shot/annabelle.json" || exit 1
done
```

For a Cycles change use separate before and after directories, replace the final engine argument with `cycles` and pass the earlier `cycles.json` to the same checker. Compare Metal with Metal. Use the CPU smoke test below for CPU coverage. For stochastic changes, inspect differences against a fixed reference before accepting a new baseline.

The two-argument check requires separate complete sequences, matching shot dependency hashes, settings and hardware, ordered fresh frames and valid PNG checksums. It writes `budget.json` and `frames.csv`. Both native and total elapsed time must stay within the baseline. Inspect first-frame cost, warm p95 and sampled RSS too. Repeat noisy results in reversed order and retain both trials. Use the [frozen EEVEE checks](annabelle-performance.md#reproduction) separately when that baseline is available.

For a behavior-preserving upgrade, flag any alpha change, RGB error over two 8-bit levels, or worst-frame RGB or adjacent-frame change RMSE above 0.02 levels. These review thresholds allow localized rounding noise observed on M1 Max. A flag requires inspection. Review motion at full size and check the worst frame and its neighbor. For intended lighting changes, compare both builds with a fixed Cycles reference before approving new baseline images. Use a short focused shot for the affected effect if the two tracked sequences lack coverage.

## Source and build outputs

- `sync` checks out the pinned upstream commit under `.build/sources/<tag>`, initializes the matching Apple library submodule and fetches LFS inputs. Python library objects are excluded. The upstream repository itself includes unused source for platforms and modules that are excluded from this build.
- [build.ts](native/build.ts) makes a disposable build tree under `.build/native-src-<tag>`. The source checkout remains unchanged. Every overlay edit is derived from the original pinned file. The native Blender and standalone Mantaflow build directories are `.build/native-<tag>` and `.build/mantaflow-<tag>`.
- [headless.cmake](headless.cmake) selects render backends. [lean.ts](native/lean.ts) edits CMake dependencies, source lists, shader generation, RNA and mixed implementation files before configuration. [offscreen.mm](native/offscreen.mm) creates Metal contexts for Annabelle and shader workers. Lumi uses its own offscreen Metal pipeline. Cycles and Lumi also support CPU rendering. All three engines run without a desktop window.
- [discover.ts](native/discover.ts) registers Blender nodes at build time. [cycles.cpp](native/cycles.cpp), [settings.inc](native/settings.inc) and [passes.inc](native/passes.inc) register the native Cycles render engine, RNA properties and render passes. Review settings, pass names and device selection against the pinned source on version updates.
- [stage.ts](native/stage.ts) follows dylib dependencies from the renderer, Mantaflow and dynamically loaded CPU and Metal denoisers. Staging and the audit share [bundle checks](bundle.ts). Staging and the CLI use the same [probe and protocol version](native/protocol.ts), which the build passes to the bridge. Preserve bundled license notices. The Cycles resource path contains shader and kernel sources for the Metal compiler.

### Native boundary

The executable accepts only the ASD3D job channel. [runtime.inc](native/runtime.inc) creates an empty database and registers synchronous operators. [context.inc](native/context.inc) provides scene and view-layer access. Bare window, workspace and screen records carry the active scene and selection for native operator polling. They have no OS window, editor areas, keymaps or event loop. Render defaults and asset library paths still use Blender data structures. Serialized types and some field descriptions retain UI terminology.

| Retained subsystem | ASD3D use |
| --- | --- |
| DNA, RNA, kernel and dependency graph | Typed data, animation evaluation, constraints, rigging, modifiers and simulation |
| BMesh, geometry nodes and selected editor functions | Topology, UVs, weights, material slots, keying, import and baking |
| Render pipeline, draw manager, GPU and compositor | Annabelle, Grease Pencil, shader compilation, passes and final image composition |
| Lumi | Evaluated mesh, strand, cloud and volume previews on CPU or Metal |
| Cycles and denoising devices | Path tracing, texture and lighting bakes |
| Image, font, movie and asset IO | Text geometry, textures, sequences, color management and asset decoding |
| Mantaflow and OpenVDB | Fluid kernels, density grids and cached simulation playback |

The public project format and TypeScript entry points stay in ASD3D. Scripts that invoke arbitrary Blender operators need a [compatibility check](../docs/project.md#choosing-an-operator). The modal transform dispatcher and editor macros are absent.

### Maintaining mode switches

Blender's mode enum describes what an object type can support. The runtime can register `object.mode_set` without registering every mode's toggle. In [the overlay](native/lean.ts), keep the following checks together when updating `object_modes.cc` and `object_edit.cc`.

- Resolve the entry or exit toggle and check its execution callback before dispatch. A missing toggle must never reach a diagnostic that reads its name through a null pointer.
- Propagate a failed switch as `OPERATOR_CANCELLED` from both mode-setting operators. Update the saved mode and apply mesh selection options only after success.
- Run the [native operator regression](../tests/render.test.ts) against the staged executable. It checks Edit → Object → Edit restoration and verifies that unavailable Sculpt and Weight Paint requests exit with a reported error and no crash.

For upgrades, review each source slice against the pinned checkout. Unchanged overlay output is an error for a requested file patch. Test a new build directory as well as incremental builds, since an old generated header can conceal a missing dependency. Run `bun engine/audit.ts` after staging. It checks the Ninja target, compiled outputs, sources bundled into unity files, generated resources, link command, symbols and staged libraries. A binary cache hit skips graph inspection in CI because it contains only the installation and CMake cache.

## TypeScript and native boundaries

[jobs.ts](../src/jobs.ts) resolves project settings, selects the device and runs each trusted shot or bake in a fresh Bun process. [worker.ts](../src/worker.ts) dispatches frame rendering, Cycles baking or simulation. [render.ts](../src/render.ts) owns video resume and output publication. [bakes.ts](../src/bakes.ts) publishes complete bake generations and checks them on playback. The worker compiles each frame into native instructions. [bridge.cc](native/bridge.cc) executes them through Blender's native reflection system (RNA), operators and dependency graph. [mesh.cc](native/mesh.cc) dispatches typed selections and arguments to the native BMesh operator registry. Native callbacks can submit more instructions and await queries over a private stdin/stdout stream. A shot keeps its native process open. [incremental.ts](../src/incremental.ts) groups compiled commands by stable object ID, compares immutable signatures and hashes each binary payload. The first frame builds the scene. Compatible frames send changed properties and geometry. The bridge holds the render context and Cycles session until release. The build overlay refreshes the small pipeline graph separately from the persistent engine graph. The engine exits with the shot.

A native read flushes a complete isolated frame before answering. Unsupported operations and incompatible command streams also use full construction. The compiler separates rig setup, user callbacks and camera direction. The private reset command releases the render context, replaces Blender Main and discards old handles. Rebuild the engine and CLI together when changing this protocol.

### Frame update invariants

- Compare owner groups before the shared command stream. A callback can refer to the same object by a different RNA path. Replay later assignments to fields touched by compiled edits, then apply final render settings.
- Camera direction can modify projection and transforms after the comparison. Restore the authored camera settings before directing the next frame. Set the projection explicitly in both directions so a perspective shot cannot inherit `ORTHO`.
- A position-only update preserves vertex groups. When `BKE_mesh_nomain_to_mesh` replaces geometry, even a UV or face-index change can discard weights. Replay the affected mesh's vertex groups and weight batches. The armature modifier survives replacement.
- Keep shared embedded images in shot scratch space. Give generated OpenVDB grids unique frame paths and remove the previous frame directory only after the next frame renders successfully. The worker cleans up the remaining scratch files when the shot ends.

The [persistent render test](../tests/production.test.ts) compares sequence frames with isolated renders and checks graph reuse. The [volume test](../tests/render.test.ts) checks that current grids remain available while obsolete grids are removed.

### Reading a frame trace

With `ASD3D_TRACE=1` and `--verbose`, stderr reports the following records. Durations are in milliseconds.

| Record | Fields in order |
| --- | --- |
| ASD3D_WORKER | frame number, evaluation, preparation, publication |
| ASD3D_FRAME | submitted and total command counts excluding render, diff and staging, JSON encoding, round trip, callback evaluation |
| ASD3D_BATCH | native JSON parsing, command execution |
| ASD3D_PIPELINE | pipeline graph, full render pipeline, file writing |
| ASD3D_LUMI | triangles, mesh builds, cache hits, uploads, draw calls, initialization, sync, setup, raster, resolve, GPU time, CPU projected vertices (including shadows) |
| ASD3D_ENGINE | graph reuse flag, engine graph evaluation, renderer call |

For `ASD3D_LUMI`, the first five fields and the final field are counts. The final field counts CPU vertex projections across camera and shadow passes and is zero on Metal. A mesh split across several materials can add draw calls without adding projections. See [Lumi diagnostics](lumi.md#diagnosing-reuse) for examples.

The first field of `ASD3D_ENGINE` is 1 when the engine already had a dependency graph at initialization. Engine measurements are inside the pipeline time. The round trip includes every native request for the frame, including camera queries. Subtract the sum of native batch times to estimate transport and scheduling overhead.

`ASD3D fallback: isolated frame` indicates that a callback needed immediate execution or the frame was already isolated. These frames omit `ASD3D_FRAME`. With `ASD3D fallback: incompatible construction`, the worker rebuilds the scene and uses that frame as the baseline for subsequent comparisons.

Large meshes, point clouds and scalar fields use typed binary buffers. [volume.cc](native/volume.cc) writes temporary OpenVDB grids. Nothing is written into the source package.

[spatial.cc](native/spatial.cc) reads evaluated objects, world transforms, camera matrices and triangle buffers from the render dependency graph. [spatial.ts](../src/spatial.ts) uses those snapshots for projection and mesh queries. [cameras.ts](../src/cameras.ts) applies camera direction after native callbacks. Review and profile use the same worker and native session protocol without writing a rendered frame.

Blender's stock fluid modifier embeds a Python scheduler. It is disabled. [flow/build.ts](native/flow/build.ts) extracts the preprocessed C++ solver sources from the same pinned checkout, strips generated scripting wrappers, and compiles the solver with TBB. [flow/manta.h](native/flow/manta.h) supplies native ownership without a binding registry. [flow/flow.cpp](native/flow/flow.cpp) exposes the kernels to Bun through a small C ABI. [manta.ts](../src/manta.ts) manages the library and domain lifetime. [gas.ts](../src/gas.ts) and [water.ts](../src/water.ts) schedule the kernels and provide emission and obstacle grids. [region.cpp](native/flow/region.cpp) uses OpenVDB to convert closed obstacle and source meshes to signed distances. A simulation stays alive between rendered frames in its shot. [simcache.ts](../src/simcache.ts) stores compressed grids, liquid meshes and particles and native evaluated geometry. [lighting.ts](../src/lighting.ts) uses native UV packing and Cycles baking to produce a combined or indirect lightmap. [texture.ts](../src/texture.ts) runs the Cycles image bake operator for all 12 passes. [materials.ts](../src/materials.ts) binds color and non-color textures separately so that a roughness or normal map preserves its numeric values. Inspect the [physics guide](../docs/project.md#physics-and-volumes) for authoring controls.

## Verification

See the [build and render measurements](benchmarks.md) for the before and after comparison, test conditions and remaining compatibility limits.

Finish staging before starting tests. The engine digest identifies cached frames, so replacing a binary during a resume test can invalidate the frames being checked. After changing the overlay, rebuild and stage before running the focused operator test.

```sh
bun run engine build
ASD3D_INTEGRATION=1 bun test tests/render.test.ts -t 'native build, runtime'
```

For a quick check of the two renderer fixes, run these focused tests. The [visibility test](../tests/render.test.ts) animates a panel through both ray types, diffuse only, glossy only, neither and back to both. Run it with Metal available. The [PNG test](../tests/review.test.ts) checks that invalid metadata with a valid CRC leaves the last verified frame and receipt intact.

```sh
./asd3d doctor --json
ASD3D_INTEGRATION=1 bun test tests/render.test.ts -t 'independent diffuse and glossy visibility'
bun test tests/review.test.ts -t 'malformed RGB metadata'
```

Confirm that `renderer.device` is `metal` in the doctor output. The focused visibility test returns early on CPU. For [frame publication](../src/delivery.ts), keep the native RGB checks consistent with the decoder used on resume. Before renaming a frame, the fast path checks chunk CRCs, requires four bytes for `gAMA` and six for RGB `tRNS` when present, and inflates every scanline. The freshly published sequence check relies on that validation and compares hashes. Standalone sequence verification decodes the PNGs again.

Run the complete checks before publishing a build. On a Metal host, confirm both `renderer.device` and `renderer.lumiDevice` are `metal`. Run `test:metal` to require GPU access and include the extra Lumi hardware checks. On a CPU-only host, use `bun run test:render` and verify the GPU paths separately before release.

```sh
bun engine/audit.ts
bun run check
bun run test
bun run test:metal
bun run test:live
./asd3d native describe scene.render.engine
./asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --engine lumi --device cpu --out .build/lumi-cpu --json
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device cpu --out .build/cpu
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device metal --out .build/metal
./asd3d render examples/Fluids.asd3d --shot poster --engine annabelle --out .build/annabelle
```

Test the installed commands together to check reuse across processes. The following commands write outside the source packages.

```sh
dist/asd3d-standalone bake examples/Gallery.asd3d --scene hall --device metal --out .build/bakes --json
dist/asd3d render examples/Gallery.asd3d --all --baked --bakes .build/bakes --engine annabelle --device metal --out .build/review --json
dist/asd3d bake examples/Fluids.asd3d --shot flow --out .build/bakes --json
dist/asd3d-standalone render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --bakes .build/bakes --engine cycles --device metal --out .build/review --json
```

Check that the gallery shots report the same `lightmap` path and the fluid frame reports the simulation directory from the shot bake. With `--verbose`, the native engine reports `ASD3D_BACKEND` for each render or bake using the device selected inside the renderer. Engine discovery lists registrations. An operator's availability depends on the active mode, selection, context and build features. Test the relevant path with a real scene when adding coverage.

Render tests need ffprobe. When no GPU is accessible they check the Annabelle error path. Run the tests again with GPU access to verify actual Annabelle and Metal Cycles renders. The workspace digest includes both native binaries. After changing the lock, sync and build again, inspect the staged tree, run the tests and compare representative images and animation frames.
