# Staging Database Operations, Backup & Restore Drill

Last updated: 2026-12-29

## Provisioning a Staging PostgreSQL Database (Requires Authorised Adult Account)

1. Create an **isolated staging** PostgreSQL 16 (or Supabase) project — never reuse production.
2. Enable TLS (`sslmode=require` / `PG_SSL=true`, `PG_SSL_REJECT_UNAUTHORIZED=true`).
3. Configure pooled or direct `DATABASE_URL` in your staging host's secret manager.
4. Boot VANTA with `VANTA_ENV=staging`: advisory-locked migrations `0001`–`0004` run automatically on startup and verify all `27+` tables (RLS enabled) plus leasing columns.

## Operational Health Verification

Inspect `GET /api/v1/diagnostics/database` (never exposes credentials):
- Confirm `healthy: true`, acceptable `latencyMs`, `migrations.pending: []`, `migrations.checksumDrifts: []`, `migrations.schemaCompatible: true`.
- Monitor `pool.waiting` (non-zero indicates saturation — tune `PG_POOL_MAX` or `PG_STATEMENT_TIMEOUT_MS`).
- Monitor `recovery.expiredRunningTasks` and `recovery.blockedUnknownEffectTasks`.

## Backup & Restore Test Drill (Staging)

1. Enable automated daily snapshots + PITR on the staging database.
2. Declare metadata env vars (`VANTA_BACKUP_PROVIDER`, `VANTA_BACKUP_SCHEDULE`, `VANTA_BACKUP_RETENTION_DAYS`).
3. Take an on-demand snapshot (or `pg_dump --format=custom --no-owner --no-acl`).
4. Restore into a **fresh temporary database** (`createdb` + `pg_restore`), never over a live instance.
5. Point an isolated local VANTA check at the restored DB and verify:
   - Row counts for `users`, `tasks`, `audit_events`, `integrations`, `memory_records`.
   - `GET /api/v1/diagnostics/database` reports `schemaCompatible: true` and `checksumDrifts: []`.
   - Keyring decrypts restored `integrations.encrypted_credentials` (confirming your keyring backup matches the DB snapshot!).
6. Tear down the temporary restore database and record the drill date.
