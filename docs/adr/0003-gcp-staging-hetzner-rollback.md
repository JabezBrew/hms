# ADR 0003: GCP Staging With Hetzner Rollback

Status: superseded
Owner: Operations
Last reviewed: 2026-06-01
Scope: historical staging and performance-validation operating model.

The following decision records the earlier deployment model. GCP and
Hetzner deployment tools have been retired. Follow the
[current operations guide](../../ops/README.md) for Oracle staging or
Hospital Edge. Recovery requires a schema-compatible release.

## Context

HMS originally used a Hetzner VPS for staging. During the transition to GCP,
operators needed to distinguish the active staging host from the retained
rollback environment.

## Decision

GCP hosted staging and performance validation behind the global external
HTTPS Load Balancer. Its private Cloud SQL connection required a separate
Compose override. Hetzner remained a rollback option and the Rust V2
Compose kit became the reusable base in `ops/compose-v2/`.

## Rejected Alternatives

- Removing Hetzner guidance immediately would have obscured the rollback
  procedure during the transition.
- Keeping Hetzner as the primary staging reference would have directed smoke
  checks, SSH access and DNS changes to the wrong host.

## Consequences

The staging runbooks needed to distinguish Cloud SQL from the Compose
`db` and `pgbouncer` services. Operators had to verify the remote environment,
deployed revision, health, smoke checks and rollback evidence.
