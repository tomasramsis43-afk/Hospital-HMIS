# Hospital HMIS

A bilingual hospital information system foundation built as a modular monolith.

## Current status

This repository is an early engineering foundation, **not a clinically validated or production-ready hospital system**. Do not use real patient data until security, privacy, operational, clinical, backup/recovery, and regulatory reviews are complete.

## Architecture

- `backend/`: Node.js + TypeScript + Fastify API.
- Database: Turso Cloud (libSQL), accessed only from the backend using `@libsql/client`.
- `frontend/`: React + TypeScript + Vite bilingual dashboard shell (Arabic RTL / English LTR).
- `docs/`: requirements, architecture decisions, workflows, and setup notes.

Turso/libSQL is SQLite-compatible, not PostgreSQL. PostgreSQL drivers, SQL dialect assumptions, and PostgreSQL migrations must not be used for this database.

## Local prerequisites

- A currently supported Node.js LTS release.
- npm.
- A Turso database URL and a newly generated database auth token.

## Backend setup

1. Copy `backend/.env.example` to `backend/.env`.
2. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` locally. Never commit `.env` or paste tokens into source code/chat.
3. Set `JWT_SECRET` (32+ random bytes), `CORS_ORIGIN`, and a one-time `BOOTSTRAP_ADMIN_TOKEN` in the local environment.
4. From `backend/`, run `npm install`.
5. Review migrations, then run `npm run migrate` against a disposable test database.
6. Use the one-time bootstrap endpoint to create the first administrator, then remove `BOOTSTRAP_ADMIN_TOKEN`.
7. Run `npm run dev` and check `GET /health/live` and `GET /health/ready`.

See [API workflow setup](docs/API_WORKFLOWS.md) and [implementation status](docs/IMPLEMENTATION_STATUS.md).

See [Turso setup](docs/TURSO_SETUP.md) and [architecture](docs/ARCHITECTURE.md).

## Safety and security

- The browser must never connect directly to Turso or receive database credentials.
- Use secrets in the hosting provider for production credentials.
- A database token was exposed during initial setup; revoke/rotate it before use.
- No real patient information in development, demos, or automated tests.
- Financial and clinical workflows require dedicated authorization, audit, idempotency, and independent validation.
- Emergency care must not be blocked by payment collection.

## Development deployment

A development deployment is currently running on Render:

- Web dashboard: https://hospital-hmis-web.onrender.com
- Backend API: https://hospital-hmis-api-iwq1.onrender.com
- Liveness: https://hospital-hmis-api-iwq1.onrender.com/health/live
- Readiness (includes a live database `SELECT 1` check): https://hospital-hmis-api-iwq1.onrender.com/health/ready

The services are for development verification only. A successful health probe and CI build do not establish clinical, financial, privacy, or production readiness. Do not use real patient data. Keep database credentials and bootstrap secrets in Render environment secrets only; never commit them. Remove the one-time `BOOTSTRAP_ADMIN_TOKEN` after creating the first administrator.
