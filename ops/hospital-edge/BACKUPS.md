# Encrypted PostgreSQL backups

Choose a capture schedule that meets the hospital's data-loss budget. This
optional job backs up one database as a [custom archive](https://www.postgresql.org/docs/16/app-pgdump.html).
Recovery is to the selected dump. There is no WAL shipping, point-in-time
recovery or automatic cleanup. Keep the existing production deployment
backup, retention and restore requirements in force. These files have a
different format from the base profile's deploy receipts.

Protect the private site configuration, release and trusted manifest, CA
and DNS state, local delivery service and any external artifacts separately.
Keep encrypted copies away from the node and test recovery without the WAN.
Escrow the decryption identity independently of the node and cloud account.
A local spool alone cannot recover from loss of the node.

## Capture during a WAN outage

Preinstall [age](https://github.com/FiloSottile/age), Bash and cron on the
node. Use an authenticated build of age that supports the chosen native
recipient. On an isolated recovery device, generate a facility-specific
key with `age-keygen -o` and a new private path. Confirm the public recipient
independently. Only that public recipient goes on the node.

Use the same dedicated deployment operator and verified release as in
[the setup guide](README.md). Create a real, operator-owned directory
outside the checkout, e.g. `/var/lib/hms-edge-backup`, mode 0700, on private
encrypted storage. Use a trusted parent directory, disable core dumps and
protect swap. Create `capture.env` there, mode 0600, with one literal setting
per line. Replace the placeholder and review both limits in bytes.

```dotenv
AGE_RECIPIENT=<public age1 or age1pq1 recipient>
BACKUP_MAX_BYTES=34359738368
BACKUP_RESERVE_BYTES=10737418240
```

```bash
python3 ops/hospital-edge/backup.py capture /var/lib/hms-edge-backup
```

The job holds the host deployment lease, checks the running PostgreSQL
service and single active facility against the private edge settings,
and streams `pg_dump -Fc` into age. The only dump bytes written to the spool
are encrypted. The job checks the input and output headers and both exit
statuses before publishing a timestamped `.dump.age` file with the ciphertext
SHA-256 in its name. This check cannot establish decryptability or validate
the database contents. Test those in the recovery drill below.

The default limit of 32 GiB covers local captures, including retained and
interrupted files. The default free-space reserve is 10 GiB. Allow extra
space for the largest read-back, database growth, WAL, release images and
the longest outage. A full spool or low free space causes capture to fail
without retiring prior backups. Monitor the last successful capture, free
space and unsent age locally. Keep a separate approved retention process.
Never retire the last tested recovery point or unsent archives. Investigate
stale `.capture-*` and `.hms-readback-*` files with jobs stopped. Use a new
private state directory for a different site or recipient, retaining the
prior queue and keys.

## Optional R2 or S3 sync

Obtain approval for the destination and retention policy. Use a dedicated
private bucket, restricted object credentials and a tested independent
recovery copy. On a trusted administrative host initialize a dedicated
[restic repository over HTTPS](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html#s3-compatible-storage).
The job never initializes, forgets or prunes snapshots. Install the tested
restic version on the node. Restrict outbound access to the approved service
and required DNS. Provide `sync.env` next to `capture.env`, mode 0600, with
exactly these four fields. Use a private editor and never source the file.

```dotenv
RESTIC_REPOSITORY=s3:https://s3.amazonaws.com/<bucket>/edge
RESTIC_PASSWORD=<repository password>
AWS_ACCESS_KEY_ID=<bucket access key ID>
AWS_SECRET_ACCESS_KEY=<bucket secret>
```

For [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/), use
`s3:https://<account-id>.r2.cloudflarestorage.com/<bucket>/edge`.
Test the selected provider, region and permissions with synthetic data
before authorizing any clinical upload.

```bash
python3 ops/hospital-edge/backup.py sync /var/lib/hms-edge-backup
```

Each invocation attempts the oldest queued file. It holds a separate lock
and does no database work. The shared [backup helper](../backup_retention.py)
verifies the exact snapshot, owner, path and repository health and reads
the whole encrypted object back to compare size and SHA-256. Only then
does the job write a private `.synced.json` receipt. Keep independent
authenticated records of the owner, snapshot ID, path, digest and matching
release for recovery. A receipt records a past verification. It cannot
establish present availability or protect against cloud account compromise.

Schedule the two commands independently using the operator's
[example crontab](backup.cron.example). Adapt the absolute paths to the
verified release. Omit the second line for local capture only. Alert on
failures and the age of the oldest unsent item. A network failure leaves
the file queued for the next sync. An interrupted verification may create
a duplicate remote snapshot. Investigate repeated failures promptly because
the oldest item takes priority. Keep the node capable of capture with
`sync.env` and restic absent.

## Isolated recovery drill

Start with synthetic data and repeat for each release, key rotation and
storage change. Use a private, non-recorded shell, encrypted volumes, a
separate disconnected recovery LAN and the matching approved release.
Keep real delivery, integrations and all production traffic blocked.

1. On an authorized recovery station, select an independently recorded
   snapshot, verify its owner and path and retrieve only the encrypted
   file with `restic dump` to a new private file. Alternatively recover a
   retained local ciphertext. Check its digest against the independent
   record before transferring it to the isolated recovery host.
2. Recover the private site settings, authenticated offline bundle and
   matching CA state under controlled custody. Follow [offline loading](OFFLINE.md)
   and check the settings with `python3 ops/hospital-edge/edge_config.py check`.
   On the **empty replacement host only**, use the verified
   `hms_edge_compose` helper from the setup guide to start only the pinned
   database. Verify the container ID and image against the approved release.
   Restore the separately protected `caddy_data` volume including the original
   private signing key with Caddy stopped. Verify the public CA fingerprint
   independently. Both `postgres_data` and `caddy_data` need their original
   `hms-hospital-edge_` volume prefix, `com.docker.compose.project=hms-hospital-edge`
   and `com.docker.compose.volume` set to the unprefixed volume name.
   Confirm the destination is empty and the selected recovery point belongs
   to this facility. Never load an untrusted PostgreSQL archive.

   ```bash
   hms_edge_compose up -d --no-deps --no-build --pull never --wait db
   recovery_db=$(hms_edge_compose ps -q db)
   ```
3. Using Bash on the isolated host, set `archive` and `identity` to the
   protected file paths and `recovery_db` to the confirmed local container
   ID. Check full decryption first. Restore into the empty database with
   the image's own `pg_restore`. Suppress database diagnostics and stop on
   any failure. Retain the failed state for private investigation.

   ```bash
   set -euo pipefail
   age --decrypt -i "${identity:?}" "${archive:?}" >/dev/null 2>&1
   age --decrypt -i "$identity" "$archive" 2>/dev/null |
     python3 ops/deploy-lease.py -- env -i PATH="$PATH" HOME="$HOME" \
       docker --host unix:///var/run/docker.sock exec -i "${recovery_db:?}" sh -ec \
       'export PGUSER="$POSTGRES_USER" PGDATABASE="$POSTGRES_DB"
        exec pg_restore --exit-on-error --single-transaction --no-owner --no-acl -d "$PGDATABASE"' \
       >/dev/null 2>&1
   ```

4. Verify aggregate counts, schema epoch, original setup audit evidence,
   facility, onsite networks, offsite denial and recovery time privately.
   On the replacement edge project start the
   matching release with `python3 ops/hospital-edge/start.py --bundle "$edge_bundle" --sha256 "$edge_manifest_sha256"`
   without bootstrap or policy replay. Repeat [the acceptance drill](README.md#acceptance-drill).
   Verify the restored owner and access controls. Reconcile any intervening
   writes and invalidate unsafe sessions before any separately approved
   cutover. Keep the original system fenced throughout a real recovery.
