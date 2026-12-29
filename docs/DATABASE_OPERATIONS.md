# Database Operations, Backup & Recovery Checklist

Last updated: 2026-12-29

## 1. Environments

- **Local dev:** `DB_DIALECT=sqlite`, `VANTA_DB_PATH=./data/vanta.sqlite` (WAL mode, foreign keys on, serialized async transactions).
- **Production / Staging:** `DB_DIALECT=postgres`, `DATABASE_URL=postgresql://...` (auto-selected if `DATABASE_URL` is set), `PG_SSL=true`, `PG_SSL_REJECT_UNAUTHORIZED=true`.
- **Adult account note:** Provisioning a hosted PostgreSQL / Supabase project with paid backups or PITR requires an authorised adult account holder.

## 2. Diagnostics Endpoint

Authenticated operators/owners can inspect non-sensitive runtime health via:

`GET /api/v1/diagnostics/database`

Reports:
- Engine & dialect (`sqlite` / `postgres`)
- Connectivity status & round-trip query latency (`ms`)
- Connection pool counts (`total`, `idle`, `waiting`)
- Migration status (`expected`, `applied`, `pending`, `checksumDrifts`, `missingTables`, `missingLeaseColumns`)
- Backup metadata posture (`configured: true/false`)
- Lease recovery posture (`workerId`, `leaseDurationMs`, `heartbeatIntervalMs`, `expiredRunningTasks`, `blockedUnknownEffectTasks`, `killSwitchActive`)

`DATABASE_URL`, usernames, passwords, and TLS keys are never returned.

## 3. Migration Safety Rules

1. Migrations live under `db/migrations/postgres/` (`0001`–`0004`) and run under `pg_advisory_lock`.
2. **Never edit an already-applied migration file.** SHA-256 checksum drift halts startup and flags `schemaCompatible: false` in diagnostics.
3. **All production migrations must be additive** (new columns nullable or with safe defaults; new tables with `ENABLE ROW LEVEL SECURITY`).
4. **Always back up before applying migrations to staging/production.**

## 4. Backup & Recovery Checklist

- [ ] Enable automated daily snapshots + Point-In-Time Recovery (PITR) on your hosted PostgreSQL / Supabase project.
- [ ] Declare backup metadata in VANTA environment variables so diagnostics reflect reality:
  - `VANTA_BACKUP_PROVIDER` (e.g. `supabase_pitr`, `rds_snapshots`)
  - `VANTA_BACKUP_SCHEDULE` (e.g. `daily_0200_utc_pitr_7d`)
  - `VANTA_BACKUP_RETENTION_DAYS` (e.g. `30`)
- [ ] Test restoring a snapshot into an **isolated staging database** at least monthly.
- [ ] Verify `VANTA_KEYRING_JSON` is backed up in a separate secret manager (without the keyring, restored encrypted credentials cannot be decrypted!).
- [ ] Confirm `GET /api/v1/diagnostics/database` reports `healthy: true`, `pending: []`, `checksumDrifts: []`, and `schemaCompatible: true` after recovery.
- [ ] Before re-enabling autonomous task execution after a restore, activate the global kill switch, inspect `expiredRunningTasks` and `blockedUnknownEffectTasks`, and reconcile any uncertain external side effects manually.

## 5. Graceful Shutdown & Reconnection

- On `SIGTERM` / `SIGINT`, `src/server/index.ts` stops the autonomy worker loop, closes the HTTP server, and calls `db.close()` (`pool.end()` for PostgreSQL).
- Connection pool exhaustion fails cleanly after `PG_CONNECTION_TIMEOUT_MS` instead of hanging indefinitely.
