# Hospital HMIS

A secure, bilingual hospital information system foundation. This repository starts as a modular monolith with a Spring Boot API, React/TypeScript web client, and PostgreSQL.

## Current status
This is an initial engineering foundation, not a clinically validated or production-ready hospital system. Never use real patient data until security, privacy, operational, clinical, and regulatory reviews are complete.

## Architecture
- `backend/`: Java 21, Spring Boot REST API; modular package boundaries.
- `frontend/`: React + TypeScript + Vite.
- `docs/`: requirements, architecture decisions, workflow specifications.
- `infrastructure/`: local development and deployment configuration.

## Local prerequisites
- Java 21
- Node.js LTS (verify the current supported LTS before installation)
- Docker Desktop / Docker Engine with Compose

## Start local dependencies
```bash
docker compose up -d postgres
```

Backend and frontend setup instructions will be completed in their respective directories as implementation progresses.
