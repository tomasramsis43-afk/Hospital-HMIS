# Architecture decision record

## Current foundation

- Modular monolith API: Node.js + TypeScript + Fastify.
- Database: Turso Cloud (libSQL), accessed only by the backend through `@libsql/client`.
- Web client: React + TypeScript (to be implemented in a later increment).
- Deployment target: Render, subject to an explicit deployment and cost review.

## Why the backend uses the official libSQL client

The selected database is Turso, not PostgreSQL. The official JavaScript client provides a direct supported connection path for the backend. This avoids pretending that a PostgreSQL JDBC driver can connect to a libSQL endpoint. The database adapter is isolated under `backend/src/infrastructure/database` so the persistence layer can be replaced if future workload tests require another database.

## Non-negotiable design rules

- The browser never connects directly to Turso and never receives a database token.
- All authorization and validation happen server-side.
- Money is stored as integer minor units with an explicit currency code.
- Every financial operation uses an idempotency key and an immutable audit trail.
- Clinical records are append/amend with attribution; administrative staff cannot author or approve clinical decisions for clinicians.
- Paper-first clinician workflow remains supported; authorized records staff digitize source documents while preserving author, document date, entry operator, scan, and review status.
- Emergency care must not be blocked by payment collection.
- No real patient data in development, demos, or automated tests.

## Open validation items

Turso's suitability for the hospital's write concurrency, transaction patterns, backup/restore, data residency, retention, and recovery requirements must be proven by tests and a compliance review before production approval. A successful connection check alone is not evidence of production suitability.
