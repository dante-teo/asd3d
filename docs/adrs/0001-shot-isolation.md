# 1. Isolate shots and reuse native state within a shot

**Accepted.** Scene modules can keep mutable state and native callbacks can change the evaluated scene. A production must support rendering one shot independently, previewing an isolated frame and resuming an interrupted sequence. Starting a renderer for every frame would repeatedly load the same geometry and initialize the same pipelines.

## Decision

Keep manifests declarative. Inspection and validation read metadata without importing production scripts. Execute trusted shots in fresh Bun workers. A worker can keep a native session for the shot and submit incremental changes when the command stream is compatible. Rebuild on incompatible edits and isolate reads that need the complete scene.

## Consequences

A fresh process limits state leakage across shots. It provides no security sandbox. Trusted code runs with the caller’s permissions. Authors must describe each frame independently for deterministic replay. Preserve [frame update invariants](../ARCHITECTURE.md#frame-update-invariants) and compare sequential output with isolated renders when changing reuse. Persistent simulation needs explicit cache and playback rules.
