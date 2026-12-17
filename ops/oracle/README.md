# Oracle staging from the Mac

Run `./deploy` from the repository root to release a reviewed, tested Git
commit to the configured Oracle synthetic staging VM. The command works with
local commits. It does not push to Git, publish to a registry, provision a VM
or run the test suite. Plan a maintenance window for migrations.

## One-time setup

1. Prepare the [Ubuntu ARM64 host and Cloudflare Tunnel](../free-testing/README.md).
   Enable Tailscale on both machines and permit OpenSSH only from authorized
   operators. Configure a non-root operator with access to the local Docker
   engine. Check disk space and preinstall the reviewed infrastructure images
   for the selected profiles. Allow no inbound web or database ports.
2. Install the reviewed operations tree privately on the host under
   `/opt/hms/ops`, independently of incoming bundles. Existing installations must update the
   trusted helpers to the reviewed version before using the new command.
   Keep the stage tool,
   prebuilt verifier, retention and state helpers and deployment lease together.
   Ensure the operator owns `/opt/hms-bundles`, `/opt/hms-releases`,
   `/opt/hms-private` and `/opt/.hms-deploy-state` with mode 0700.
   Use real paths with no group or other write access in any parent directory.
   Keep the existing private env file outside the release tree at mode 0600.
   Set `HMS_SEED_DEMO_DATA=false` and `HMS_DEMO_SEED_PROFILE=off` for upgrades.
3. On the Mac, install Python 3, Git, OpenSSH and Docker Desktop with the
   local ARM64 builder. Start with a private copy of [config.example](config.example).
   If a configuration already exists, review it privately instead of replacing it.

   ```sh
   mkdir -p "$HOME/.config/hms"
   chmod 700 "$HOME/.config/hms"
   (umask 077 && set -C && cat ops/oracle/config.example > "$HOME/.config/hms/oracle.json")
   ```

4. Edit `~/.config/hms/oracle.json` privately. Set `host` to the verified
   Tailscale IPv4 address and `user` to the operator account. Point
   `identity_file` at its existing private SSH key. Use regular files that
   you own, mode 0600, with absolute or home-relative paths without spaces.
   OpenSSH runs in batch mode with an explicit identity, independent of
   personal SSH aliases and agent keys.
5. Fetch the VM's Ed25519 **host public key** from a trusted independent
   channel such as the Oracle console. Verify its fingerprint. Put exactly
   one OpenSSH entry in the dedicated `known_hosts_file`, using the value
   of `host_key_alias` as its first field, e.g.
   `oracle-staging ssh-ed25519 VERIFIED_BASE64_PUBLIC_KEY`.
   Stop on a mismatch and verify the host independently before changing pins.
6. Match `domain` to the server's `CLIENT_DOMAIN`. Keep `public` false for
   Cloudflare Access. Set it true only for an explicitly approved
   [public HMS login](../free-testing/README.md#public-login-page-explicit-opt-in).
   Confirm the absolute `env_file` and `stage_tool` paths on the host.
   Keep all host addresses, pins, SSH configuration and credentials out of Git.

## Routine release

Run local checks, commit the tested changes and check that Git is clean,
including non-ignored untracked files. Then run the command once.

```sh
./deploy
```

The Mac checks the remote prerequisites, builds Linux ARM64 images from
the selected commit, checks the archives and transfers the three bundle
files over pinned SSH. The VM stages the release under its full Git SHA,
verifies the artifacts and settings, checks storage, backs up the database,
drains writers, migrates and restarts the services with pinned images. The
command verifies running identity, origin readiness and the selected edge
policy. Complete the [authenticated browser checks](../free-testing/README.md#4-verify-before-calling-it-live)
before declaring the release live.

## Other commands

| Command | Scope |
| --- | --- |
| `./deploy --dry-run` | Preview the default operation, Git state and local settings offline. No build, SSH or remote checks. Read any blocked message. |
| `./deploy status` | Verify the recorded current release against running containers and show its SHA and schema epoch. |
| `./deploy verify` | Check the recorded release, loopback readiness, served build and anonymous API denial. Check the same over public HTTPS or require the configured Access challenge. |
| `./deploy logs` | Count errors, warnings and other lines across up to 200 recent lines each from the API and worker. No raw log output. |
| `./deploy backup` | Run the current release's pinned database backup on the VM in `/opt/.hms-deploy-state/prebuilt/hms-free-test/backups`. |
| `./deploy rollback` | Redeploy the retained, verified previous compatible release using the guarded prebuilt path. |
| `./deploy rollback FULL_SHA` | Additionally require the selected rollback anchor to match this 40-character lowercase SHA. |
| `./deploy cleanup` | Plan removal of eligible obsolete image tags without deleting anything. The default release also requests this plan after verification. |
| `./deploy cleanup --apply DIGEST` | Use the exact 64-character lowercase digest of the reviewed plan. Changed plans or missing verified recovery anchors block removal. |

Status and logs use the release ledger and running image identity. Use
`./deploy verify` for full artifact, source and HTTP checks.
Remote actions require a valid current release receipt, matching exposure
and running application identity. Rollback requires a matching schema epoch
and does not restore the database. A deployment that fails after writer
drain can leave services stopped. Preserve the backup, ledger, schema fence,
deployment attempt, bundles, release trees and images. Do not clear the
fence, retry blindly or assume that rollback will be available. Partial
uploads, changed manifests and unexpected release files require inspection.
Keep release trees byte-for-byte clean, including no extra `.env` files or
`__pycache__` directories. If a prior tree contains extra files, review it
privately and preserve it before considering a verified restage. Never
delete extras to force verification.
Use the [recovery and retention procedure](../free-testing/PREBUILT_RELEASES.md#deployment-admission-and-recovery).
Image removal requires separate review. Cleanup does not prune volumes,
source trees, bundles, backups, shared caches or arbitrary Docker images.
