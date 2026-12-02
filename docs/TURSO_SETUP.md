# Turso connection and operational notes

The project currently targets the libSQL API exposed by Turso Cloud. The backend connects using the official JavaScript client `@libsql/client`.

## Required environment variables

- `TURSO_DATABASE_URL`: the database URL (for this project, the URL supplied by the owner).
- `TURSO_AUTH_TOKEN`: a database token. Store it only as a Render secret / environment secret. Never commit it, paste it into source code, or send it in chat.

A credential was pasted into a chat during setup. Treat that credential as exposed and rotate/revoke it before production use. The application intentionally does not contain that credential.

## Local development

1. Copy `backend/.env.example` to `backend/.env`.
2. Set the database URL and a newly generated token in the local file.
3. Install dependencies with `npm install` inside `backend/`.
4. Run `npm run dev`.
5. Check `GET /health/live` and `GET /health/ready`.

Do not use real patient data in development or test environments.

## Render

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the backend service's Environment page. Mark the token as a secret. Do not put credentials in `render.yaml`, GitHub Actions logs, Docker build arguments, or frontend variables.

## Important database design constraints

Turso Cloud uses libSQL/SQLite semantics, not PostgreSQL. Do not copy PostgreSQL-specific SQL, extensions, JSONB assumptions, sequences, or migration syntax into this project. Use explicit integer minor currency units, UTC timestamps, foreign keys, unique constraints, and carefully tested transactions. Financial posting, receipt issuance, refund processing, and audit writes must be atomic and idempotent.

Before production use, load-test concurrent reception/cashier/department workflows and validate transaction isolation, backup/restore, retention, recovery objectives, regional latency, and applicable health-data privacy requirements. This foundation is not yet approved for clinical or financial production use.
