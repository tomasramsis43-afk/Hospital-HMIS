# Security baseline (implementation gate)

This repository is not authorized for production patient information.

Before enabling patient-facing or staff workflows:
- Add authentication with secure, revocable sessions and MFA for privileged roles.
- Enforce least-privilege authorization on every API route, not only in the UI.
- Use TLS, secret management, key rotation, rate limits, request validation, and security headers.
- Define audit events for every read/write of sensitive clinical and financial data; never store secrets or unnecessary patient details in audit metadata.
- Encrypt and control access to uploaded scans and documents; use private object storage and short-lived download URLs.
- Establish retention, consent, breach response, backup, restore, RPO/RTO, and disaster recovery policies.
- Confirm applicable health-data laws and data residency with the hospital's legal/security owners.
- Conduct threat modeling, dependency scanning, penetration testing, and independent clinical workflow review.

The initial schema is a design starting point, not a complete compliant medical record or accounting ledger.
