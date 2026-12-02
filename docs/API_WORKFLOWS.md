# Implemented API workflows

All endpoints except health probes require a short-lived JWT, unless explicitly noted.

## Initial setup
- Configure `TURSO_DATABASE_URL`, a newly rotated `TURSO_AUTH_TOKEN`, `JWT_SECRET` (32+ random bytes), and a one-time `BOOTSTRAP_ADMIN_TOKEN`.
- Run `npm run migrate` from `backend/` against a disposable database first.
- Call `POST /api/auth/bootstrap-admin` once with the bootstrap token, username, display name, and a password of at least 12 characters.
- Remove `BOOTSTRAP_ADMIN_TOKEN` from the runtime environment after the first administrator is created.
- Sign in through `POST /api/auth/login`; the returned access token expires after 15 minutes.

## Admin setup
- `POST /api/admin/users`: provision users and roles.
- `PATCH /api/admin/users/:id/discount-policy`: set reception user's maximum discount amount (minor currency units) and rate (basis points).
- `POST /api/admin/clinics`, `/api/admin/providers`, `/api/admin/services`: create the master data used by reception.
- `POST /api/admin/receipt-books`: assign controlled receipt books to cashiers.

## Patient registry
- `POST /api/patients`: create a patient record (system admin or reception).
- `GET /api/patients?q=...`: search MRN, name, or phone (authorized roles only).

## Reception and cashier
- `POST /api/reception/visits`: reception assigns patient, clinic, named provider, service, queue number, and applies discount within the user's configured limits. Visit and invoice are created atomically in `awaiting_payment` / `pending`.
- `GET /api/reception/pending-payment`: cashier/reception worklist.
- `POST /api/cashier/payments`: cashier collects the exact final amount. The transaction records internal receipt book and paper sequence, creates an electronic receipt number, posts payment, and activates the visit queue atomically. The response intentionally excludes internal book and paper sequence fields.
- `GET /api/cashier/receipts/:receiptNumber`: reprint an existing patient receipt; it does not create another payment or queue entry, and the reprint is audited.

## Refunds
- `POST /api/refunds/requests`: reception creates a refund request; original payment and invoice are not deleted or modified.
- `POST /api/refunds/:id/approve`: finance approval is required; if the visit has entered consultation or is completed, both finance and medical director approval are required.
- `POST /api/refunds/execute`: cashier pays only an approved refund and records the internal payout book sequence. The patient-facing response excludes internal book details.

## Important limitations
These APIs are an implementation foundation, not a production release. They still need automated integration tests against a disposable Turso database, concurrency tests, account recovery/MFA, stronger audit coverage, document storage, operational monitoring, backup/restore validation, legal/privacy review, and clinical acceptance. Do not enter real patient data.

## Emergency department
- Configure hospital-approved triage categories through `POST /api/admin/triage-categories`. No triage scale is assumed by the software.
- `POST /api/emergency/encounters`: register a known patient or an unidentified patient using a temporary name. No invoice or payment is required.
- `POST /api/emergency/encounters/:id/triage`: authorized emergency staff records the configured triage category, presenting symptoms, and vital-sign payload.
- `GET /api/emergency/queue`: view open emergency encounters.
- `PATCH /api/emergency/encounters/:id/status`: move an encounter into care, admission, discharge, or transfer using permitted transitions.
- Emergency registration and care are not linked to cashier status; treatment must never wait for payment.

## Connected frontend modules
The web client currently includes staff login, patient registry, reception visit preparation, cashier collection with patient receipt printing, and emergency registration/triage. Access tokens are held in application memory and are not persisted to browser local storage. The UI is still missing admin setup and must be tested against a real disposable test database before operational use.

## Paper-first medical records
- Clinicians and nurses do not sign in to the software. Authorized medical-records staff transcribe the signed paper document and preserve the original author, source date, entry operator, and private scan object key.
- `POST /api/medical-records/documents`: enter the transcription and source metadata. The scan key must refer to a private object-storage integration; this repository does not yet implement file upload or object storage.
- `GET /api/medical-records/patients/:patientId` and `GET /api/medical-records/documents/:id`: authorized records staff, medical director, and auditors can inspect the record; reads are audited.
- `POST /api/medical-records/documents/:id/reviews`: medical director records whether the transcription was verified or needs correction. This is a transcription review, not a medical decision made on behalf of the clinician.
- `POST /api/medical-records/documents/:id/amendments`: append a reasoned amendment; the original source record cannot be updated or deleted.

## Laboratory and radiology
- Medical-records staff create a diagnostic order from a paper-entered `lab_order` or `radiology_order` document using `POST /api/diagnostics/orders`.
- Department worklists: `GET /api/diagnostics/lab/worklist` and `GET /api/diagnostics/radiology/worklist`. Lists are ordered by STAT, urgent, then routine priority.
- Department staff move an order through queued, collected, and in-progress states using `POST /api/diagnostics/orders/:id/status`. The server rejects invalid state transitions.
- The assigned department records a structured result with `POST /api/diagnostics/orders/:id/results`; this completes the order. Results are append-only and reads are audited.
- The frontend includes separate role-gated laboratory and radiology worklists.
- Limitations: no analyzer/PACS integration, specimen barcode workflow, image/report upload, critical-result escalation, or clinician result acknowledgement yet.

## Printable clinical paper forms
The frontend includes Arabic/English A4 print templates for outpatient consultation, medical history/examination, prescriptions, laboratory requests, radiology requests, emergency assessment/treatment, nursing notes, and discharge summaries. Clinicians and nurses complete and sign these on paper; authorized medical-records staff later transcribe the signed source into the paper-first medical-record module. The print templates do not create a clinical record or replace a signed source document.

## Pharmacy and medication inventory
- System administrators manage the medication catalog through `POST /api/pharmacy/medications`; authorized pharmacy staff receive batches through `POST /api/pharmacy/stock-lots`.
- Medical-records staff queue a prescription using `POST /api/pharmacy/prescriptions` after its paper transcription has been verified by the medical director. The source document must be of type `prescription` and contain an `items` array with medication IDs, integer quantities, and optional instructions.
- Pharmacy staff use `GET /api/pharmacy/worklist` and `GET /api/pharmacy/prescriptions/:id` to process the queue. Available stock lots are returned by `GET /api/pharmacy/medications/:medicationId/lots`, ordered by earliest expiry.
- `POST /api/pharmacy/dispenses` records a partial or complete dispense. Database triggers enforce matching medication/lot, non-expired lot, available stock, and remaining prescribed quantity; stock balances and prescription status update with the dispense. Dispense history is append-only.
- The pharmacy worklist/dispensing screen is connected. Catalog management and receiving screens, barcode scanning, substitutions, controlled-drug workflows, interaction checking, and dispensing labels remain to be implemented and clinically validated.


## Inpatient admissions and bed management
- `GET /api/inpatient/wards` and `GET /api/inpatient/beds`: authorized operational staff view active wards and the bed occupancy board.
- `POST /api/inpatient/wards` and `POST /api/inpatient/rooms`: system administrators configure wards, rooms, and their beds. Room creation is atomic with its bed records.
- `POST /api/inpatient/admissions`: authorized admission staff register an active patient against an available bed, optionally linked to one outpatient visit or emergency encounter. The patient must not already have an active admission.
- `GET /api/inpatient/admissions`: list active admissions with current ward, room, and bed.
- `POST /api/inpatient/admissions/:id/transfer`: move an active admission to another available bed with a mandatory reason. Old and new assignments and the transfer event are preserved.
- `POST /api/inpatient/admissions/:id/discharge`: configured clinical/medical-records roles record discharge with a mandatory note. Discharge is not blocked by payment status.
- Database uniqueness constraints prevent multiple active occupants per bed and multiple active bed assignments/admissions for the same patient. Assignment history is append-only.
- Limitations: no nursing charting, medication administration record, inpatient billing, physician order integration, discharge-summary approval, bed cleaning/turnover workflow, or end-to-end concurrency tests yet. The interface records operational events but does not replace the signed paper clinical decision.

## General supplies inventory (migration 0015)
- `GET /api/inventory/warehouses`, `/units`, `/items`, `/balances`, `/low-stock`, and `/movements` provide authenticated read views.
- `POST /api/inventory/warehouses`, `/units`, and `/items` are restricted to `system_admin`.
- `POST /api/inventory/movements` supports `receipt`, `issue`, `transfer`, and `adjustment`. Each request includes a warehouse, reason, and 1–100 item lines. Issues require a department; transfers require a different active destination warehouse.
- Stock operations currently use `system_admin` and `pharmacy` as operator roles. Adjustments are system-admin-only and require `adjustmentDirection: increase|decrease`. A dedicated storekeeper role and approval delegation should be introduced before broad operational rollout.
- Movement posting runs in a libSQL write transaction. Each movement line produces immutable ledger entries; database triggers update balances and reject any operation that would make a warehouse/item balance negative. Transfer postings debit the source and credit the destination in the same transaction.
- Medicines are intentionally excluded: medication lots and dispensing remain in the pharmacy module.
- Current scope does not yet include purchase orders, supplier invoices, costing/valuation, barcode workflows, batch/serial tracking for equipment, or physical count sheets with dual approval.
