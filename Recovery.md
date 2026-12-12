# Deployment and database recovery

Rolling back the application changes where Nginx sends traffic. **Committed database changes remain in place.** Check schema compatibility before routing traffic to an older release.

## Choose a recovery method

| Observed condition | Recovery action |
| --- | --- |
| Migration failed and PostgreSQL rolled back the transaction | Verify the revision and affected tables. Fix the failed migration and retry. If Alembic reports an unknown revision, reconcile the deployed migration history with the database before retrying. |
| Health check failed and the previous application can still read and write the current schema | Restore the previous application and keep compatible database changes. |
| Committed changes broke compatibility, but the required data still exists or can be reconstructed | Apply a corrective migration. For example, restore a required column and backfill it from retained data. Test both application versions against a restored copy first. |
| Data was lost or corrupted and a migration cannot reconstruct it | Restore a verified backup into fresh storage or use point-in-time recovery if available. Reconcile writes made after the recovery point and obtain approval for any unavoidable data loss before cutover. |

## Recover a deployment

1. Pause deployments. Record the failed release, time, error, active slot and database revision. Stop affected writes if continued use could damage data.
2. On the deployment host, inspect the running images, gateway and database from the deployment directory.

   ```bash
   cd ~/adaptiq
   docker ps --format '{{.Names}} {{.Image}} {{.Status}}'
   cat gateway/nginx.conf
   curl -i http://127.0.0.1:8080/api/health
   docker exec adaptiq-db psql -U adaptiq -c 'TABLE alembic_version'
   ```

3. For a migration or pre-switch failure, confirm the original slot is still serving traffic. For a post-switch failure, wait for [rollout.sh](deploy/rollout.sh) to restore the prior gateway configuration. Check the actual schema and affected data before deciding whether database repair is needed.
4. If automatic rollback fails, verify the previous stack is healthy and compatible. Confirm `gateway/previous` points to that stack and release. With deployments paused, validate and reload the configuration below. If the file is missing, stale or the previous stack is gone, redeploy a known compatible release. A first deployment may have no prior release.

   ```bash
   docker exec adaptiq-gateway nginx -t -c /gateway/previous &&
     cp gateway/previous gateway/next &&
     mv gateway/next gateway/nginx.conf &&
     docker kill -s HUP adaptiq-gateway
   ```

5. Repeat the health request. Expect HTTP 200, `{"status":"ok"}` and the intended `X-Release` and `X-Slot` headers. Check the home page, resume a test session and verify a representative read and write. Resume traffic and deployments once checks pass. Record the recovered release, revision, downtime and any data loss.

## Back up and restore PostgreSQL

1. Before a risky migration, create a restricted archive on the Linux deployment host. Check both commands succeed and retain a protected off-host copy. Listing the archive alone does not verify recovery.

   ```bash
   umask 077
   archive="adaptiq-$(date -u +%Y%m%dT%H%M%SZ).dump"
   docker exec adaptiq-db pg_dump -Fc -U adaptiq adaptiq > "$archive" &&
     docker exec -i adaptiq-db pg_restore -l < "$archive" >/dev/null
   ```

2. Provision a separate PostgreSQL 17 instance named `recovery-db` with fresh storage, an empty `adaptiq` database and the `adaptiq` role. On the recovery host, set `archive` to the transferred backup path and run

   ```bash
   docker exec -i recovery-db pg_restore --exit-on-error -U adaptiq -d adaptiq < "$archive" &&
     docker exec recovery-db psql -U adaptiq -c 'TABLE alembic_version'
   ```

3. Compare the revision, critical row counts and permissions with the backup source. Point an isolated application instance at the restored database and verify session continuity and representative reads and writes.
4. For an actual recovery, stop writes and preserve the damaged database. Resolve any changes since the backup, then point the compatible application at the verified replacement. Repeat application checks before reopening writes. Record the recovery point and downtime.

## Rehearsal results — December 12, 2026

The local Docker Desktop rehearsal exited successfully using PostgreSQL 17 and cached application images from commit `29a72d4`. A temporary Git Bash adaptation of the CI rehearsal at `14daffa` used isolated Docker resources and port 18081. The candidate added a test-only migration to the same application build. Clerk responses were simulated.

| Test | Observed result | Outcome |
| --- | --- | --- |
| Deploy with sample data | Blue created a sample user and session. Green served traffic with the same user ID, session ID and expiration. | Passed |
| Fail a migration | Alembic rejected `unknown_revision`. The candidate backend stayed down. Green continued serving health requests and resumed the sample session. | Passed |
| Fail the post-switch health check | The probe saw blue response headers and deliberately rejected the response, triggering rollback. | Passed |
| Restore the previous application | The gateway returned to green. The original green backend container remained active and resumed the session. | Passed |
| Check compatibility after migration | Green resumed the original session with revision `recovery_test` and the new nullable `sessions.recovery_note` column still present. | Passed |
| Restore a database backup | A custom-format dump streamed into a fresh PostgreSQL instance. The revision matched and the green image resumed the original session there. | Passed |

The temporary test resources were removed. The rehearsal covered an additive schema change and automatic rollback. Manual gateway recovery, corrective migrations, destructive schema changes, live authentication and production database cutover were not tested.
