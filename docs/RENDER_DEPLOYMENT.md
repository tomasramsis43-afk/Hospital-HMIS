# Render deployment preparation

This repository includes a Render Blueprint and Dockerfile for the API. They are preparation only: no Render service is created by committing these files.

## Before first deployment

1. Rotate the Turso token that was pasted into chat. Do not reuse the exposed token.
2. Confirm the target Turso database is a disposable development database and contains no real patient data.
3. In Render, review the Blueprint plan before approving its first sync. The service is configured with the free plan and Frankfurt region; verify current availability and pricing in the dashboard.
4. Add `TURSO_DATABASE_URL` and the newly generated `TURSO_AUTH_TOKEN` as secret environment variables. Never add credentials to GitHub.
5. Set `CORS_ORIGIN` to the exact deployed frontend origin. Do not use a wildcard with credentials.
6. Keep one API instance during initial development. The migration runner is sequential and idempotent, but cross-instance migration locking and load/concurrency behavior have not yet been validated.
7. Review the generated `JWT_SECRET` and one-time `BOOTSTRAP_ADMIN_TOKEN`. After creating the first administrator, remove the bootstrap token from the service environment and rotate it.
8. Verify `/health/live` and `/health/ready`, then run the documented smoke tests using synthetic data only.

## Deployment behavior

The container installs backend dependencies, compiles the TypeScript API, runs the ordered SQL migrations at container startup, and starts the API. The readiness probe checks the Turso connection. A failed migration or database connection must keep the service out of ready state.

## Important limitations

- The API is an engineering foundation, not approved for real clinical or financial operations.
- No production deployment is approved by this commit.
- Do not enable multiple instances until migration serialization, idempotency, transaction contention, and concurrent cashier/queue workflows have passed tests.
- Confirm data residency, backup/restore, retention, disaster recovery, privacy, and healthcare regulatory requirements before production use.
