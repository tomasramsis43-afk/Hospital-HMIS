# Implementation status

## Implemented in the repository
- GitHub project foundation and bilingual responsive dashboard shell (Arabic RTL / English LTR).
- Connected frontend staff login, patient registry, reception visit preparation, cashier collection and patient receipt printing, emergency registration/triage, and refund workbench.
- Turso/libSQL backend connection adapter; credentials are read from server environment only.
- Ordered SQL migrations for patient registry, clinics/providers/services, visits, invoices, users/roles, receipt books, payments, refunds, audit events, and daily queue counters.
- Health/readiness endpoints and an explicit migration command.
- JWT login with scrypt password hashing, short-lived access tokens, failed-login lockout, and one-time first-admin bootstrap.
- Role-checked administration endpoints for user provisioning, reception discount limits, clinic/provider/service setup, and receipt book assignment.
- Patient create/search endpoints with MRN generation and audit events.
- Paper-first medical record entry, original-author/source-date/entry-operator provenance, private scan-key reference, audited reads, transcription review, and append-only amendments. File upload/object storage is not connected yet.
- Reception visit/invoice creation with server-calculated prices, per-user discount caps, and atomic daily sequential queue allocation per clinic.
- Cashier full-payment posting with idempotency, internal paper receipt book sequence tracking, and a patient-facing receipt payload that omits internal book details.
- Refund request, finance approval, additional medical-director approval after consultation has begun, and cashier payout workflow.
- Security headers, allowlisted CORS, and API rate limiting.
- Inpatient foundation: ward/room/bed setup, bed occupancy board, admission registration, bed transfers, discharge recording, role checks, and append-only audit events; active bed and active admission uniqueness are enforced by database indexes.
- General medical-supplies inventory, separate from pharmacy medicines: warehouses, units of measure, item catalogue, reorder thresholds, balances, receiving, department issue, inter-warehouse transfers, supervisor-only positive/negative adjustments, immutable stock ledger, database-enforced non-negative balances, movement history, and audit events. The initial operator role reuses `pharmacy` until a dedicated storekeeper role is designed.
- Installment services (multi-session dental procedures): fixed service reference number, one invoice per case, sessions with their own statuses, partial payments with an independent receipt each, collection capped at the remaining balance (guarded in SQL and by a database trigger), and the Dental Outstanding Balances report (`/api/reports/dental-outstanding-balances`). Refunds on these cases are blocked until a settlement flow exists.
- Installment screens ("الخدمات والتقسيط"): service search, new service, session actions, installment collection with receipt, and the outstanding balances report with print and CSV export (cells starting with = + - @ are escaped).
- Doctor entitlement rules: percent (basis points) or fixed amount, scoped by provider, service, provider+service or clinic, with effective dates. Rules are append-only (a rule can only be ended). The entitlement is computed once when the invoice is created and stored immutably in `invoice_commissions`, so rule changes never alter past invoices. Report: `/api/reports/doctor-entitlements`.
- Queue numbering resets by the hospital calendar day (`HOSPITAL_TIMEZONE`, default `Africa/Cairo`) instead of UTC.
- Integration tests run the real API against a temporary libSQL file, including a concurrent-payment test.
- GitHub Actions CI workflow definition and API workflow/security documentation.
- Double-entry accounting core: chart of accounts, non-overlapping periods, immutable balanced journal entries, reversal-only corrections, trial balance, income statement, balance sheet, account ledger, manual entries, and period close. Automatic postings cover doctor-entitlement accrual, cashier payments, refunds (with proportional doctor-accrual reversal), doctor waivers, and cashier shift expenses. Idempotency is keyed by source event.
- Cashier shift lifecycle: opening float, one open shift per cashier, recorded expenses, expected-cash reconciliation, counted-cash close with variance, and independent finance approval. Payments, refunds, and waiver executions now require an open shift.
- Live dashboard summary API and UI for today's visits, waiting queue, collections, active patients, pending refunds, currency, hospital date and a curated business-activity feed (read-only audit noise excluded).
- Patient identity: hashed national ID, address and emergency contact fields, duplicate detection by national ID/phone/name+DOB, explicit duplicate confirmation, and an audited merge endpoint with a `patient_merges` trail.
- Finance screen for trial balance, income statement, journal drill-down, manual journal posting, period closing, and approval of closed cashier shifts.
- Browser verification (2026-12-03, local libSQL): bootstrap and login, live dashboard, patient registration with duplicate review, reception visit creation, cashier shift open → payment → receipt, shift expense and close with zero variance, finance shift approval, and accounting trial balance, income statement and journal views. All 55 backend tests pass and the production frontend build succeeds.

## Not yet implemented or verified
- Connected frontend screens still missing for admin configuration, clinics, and reports. The pharmacy worklist/dispensing screen is connected; medication catalog and stock-receiving screens remain. Lab, radiology, paper-first medical records, and bilingual printable clinical forms are now connected.
- A focused unit test suite for discount policy is present, and the backend suite now includes accounting, automatic posting, shift, duplicate-patient and live-dashboard integration tests (55 passing). The branch is pushed but CI results have not yet been observed. Actual Turso connection and migration execution remain outstanding.
- Actual Turso connection and migration execution; a newly rotated token must be configured as a secret first.
- Render service configuration/deployment and runtime secrets.
- MFA, password reset/recovery, session revocation, granular permission matrix, and stronger authentication monitoring.
- Duplicate patient matching/merge UI and configurable MRN format. Duplicate detection and an audited merge API are implemented; merge is not yet exposed in the patient screen.
- Supervisor discount approval workflow for discounts above an employee's cap.
- Doctor waiver flow (reverse receipt, refund, re-collect the hospital share), commission rules screen, doctor entitlement report screen.
- Settlement and refund flow for installment cases, supervisor-approved over-collection. Installment screens are connected but have not been exercised in a browser against a live backend; only the API is covered by tests.
- Receipt reprint UI (backend reprint API and audit are present), void/damaged/missing paper receipt reporting, and a dedicated cashier-shift detail report screen. Shift open/expense/close and finance approval are now browser-verified.
- Refund request/approval work queue and cashier payout screen are connected; printed payout receipt UI remains.
- Emergency registration by MRN or temporary identity, configurable triage assessments, queue/status APIs, and a connected emergency screen are implemented; clinical workflow validation remains.
- Actual private document storage/upload integration, pharmacy catalog/stock receiving UI, inventory purchase orders/vendor receiving and valuation, treasury/bank reconciliation, payroll, insurance, procurement postings, operational reports, realtime updates, notifications, backups, restore drills, observability. Accounting/GL core and automatic postings are implemented; treasury/banks, payroll, insurance and purchasing postings are not. Inpatient ward/room setup, bed occupancy, active-admission worklist, admission registration, bed transfer, and discharge controls are connected to the API. Discharge remains restricted to configured clinical/medical-records roles and requires a documented note; the screen does not represent a clinician's paper order. End-to-end workflow and concurrency tests remain outstanding. Lab/radiology workflows currently use structured result entry; report file upload and clinical device integrations are not connected.
- Security threat model, privacy/regulatory review, clinical validation, concurrency/load testing, backup/restore validation, and disaster recovery exercises.

## Release gate
This is still a development foundation. Do not use real patient information or production financial/clinical operations until all required security, legal/privacy, clinical, operational, and technical release gates have passed.
