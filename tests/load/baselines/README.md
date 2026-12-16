# tests/load/baselines

Status: active
Owner: Performance Engineering
Last reviewed: 2026-12-16
Scope: checked-in load-test baseline summaries.

## Invariants

- Baselines must be sanitized and aggregate.
- Do not store raw response bodies, patient identifiers, MRNs, names, or raw
  URLs with IDs.
- Update baselines only with a clear performance reason and comparable test
  shape.

The May artifact is the historical staging stress reference. The
[December medium baseline](rust-v2-medium-ci-v2-2026-12-16.json) records
the first passing [fixed seven-role gate](../README.md#medium-scale-ci)
with live authorization checks. Its historical query verdict remains
visible. Use it only for this isolated workload.
