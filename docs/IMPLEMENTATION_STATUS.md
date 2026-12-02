# Implementation status

## Completed foundation
- GitHub repository initialized.
- Turso/libSQL selected as the current database target.
- Backend API skeleton with server-only database client and readiness endpoint.
- Initial metadata migration.
- Bilingual responsive dashboard shell with Arabic RTL and English LTR.

## Not implemented yet
- Authentication, sessions, MFA, role/permission enforcement.
- Patient registry, duplicate detection, MRN generation.
- Reception visit workflow and clinic/provider assignment.
- Pricing, discounts, invoice lifecycle, cashier collection, receipt books.
- Refund approvals and reversals.
- Emergency triage and emergency encounter flow.
- Medical records scanning, provenance, review and amendment controls.
- Lab, radiology, pharmacy, inpatient, inventory, accounting, reporting.
- Realtime updates, notifications, backups, restore drills, observability.
- Automated test suite and CI verification.

## Release gate
Do not deploy for real clinical or financial use until the above controls, legal/privacy review, concurrency/load tests, backup/restore tests, and clinical workflow validation are complete.
