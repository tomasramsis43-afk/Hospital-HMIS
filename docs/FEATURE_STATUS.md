# Feature status (audit phase 2)

Method: code reading, API-to-database integration tests, backend typecheck, and a production frontend build on branch `feat/accounting-shifts-dashboard` (55 backend tests passing). Browser-level verification on 2026-12-03 covered the live dashboard, patient duplicate review, cashier shift open/expense/close, a real payment with printed receipt, finance shift approval, and the trial balance, income statement and journal list. Statuses: DONE / PARTIAL / MISSING / FAILING / BLOCKED / NOT_VERIFIED. A feature is DONE only after it has been exercised through the real UI, API, and database; PARTIAL means some paths are not yet exposed in the UI or not browser-verified.

| Area | Status | Evidence / gap |
|---|---|---|
| Auth (JWT, scrypt, lockout, bootstrap) | PARTIAL | Implemented. Missing MFA, password reset, session revocation, permission matrix |
| Patients, reception, daily queue numbers | PARTIAL | Duplicate detection by national ID/phone/name+DOB, hashed national ID, address and emergency contact fields, and an audited merge endpoint are implemented and API-tested. Registration and duplicate review were browser-verified; uncovered merge UI remains |
| Cashier collection and receipts | PARTIAL | Idempotent collection, paper receipt book sequence, and automatic balanced GL posting, all browser-verified end-to-end with an open shift. Refund payout receipt UI is still missing |
| Cashier shifts and cash reconciliation | PARTIAL | Open/current/expense/close/approve/report APIs enforce one open shift per cashier, expected-cash calculation, variance capture, and independent finance approval. Open, expense, close and approval were browser-verified; the shift detail report has no dedicated screen and reconciliation is single-currency |
| Refunds | PARTIAL | Request, approval, payout, shift linkage, GL reversal posting and proportional reversal of the doctor entitlement (exact catch-up on a full refund). Payout receipt UI still missing |
| Doctor commission rules | PARTIAL | Rules with effective dates, immutable per-invoice snapshot, and GL doctor-dues accrual at invoice creation |
| Doctor waiver | PARTIAL | Reverses the original receipt, issues a hospital-share receipt, returns the doctor share, links the shift, and posts balanced reversal entries. Not supported for service cases |
| Dental installments | PARTIAL | API and screens exist; seats and partial payments are integration-tested. Refunds remain blocked |
| Emergency, inpatient | PARTIAL | Connected screens. Clinical validation outstanding |
| Lab, radiology, pharmacy | PARTIAL | Structured entry only. No drug catalog or receiving, no file upload |
| General inventory | PARTIAL | Ledger and transfers. No purchasing or valuation |
| Accounting / GL | PARTIAL | Chart of accounts, non-overlapping monthly periods, immutable balanced journal, reversal-only correction rules, automatic posting for invoice commission accrual, cashier payments, refunds, waivers and shift expenses, plus trial balance, income statement, balance sheet, ledger and journal APIs. Trial balance, income statement, journal list and shift approval were browser-verified. Manual posting, period closing, balance sheet and ledger are API/build-verified only. Treasury/banks, payroll, procurement and insurance postings are not connected |
| Dashboard | DONE (summary scope) | `/api/dashboard/summary` and the overview UI show live visits, waiting queue, collections, active patients, pending refunds, currency, hospital date and a curated business-activity feed. Browser-verified after a real patient → visit → payment flow; read-only audit noise is excluded |
| Reports | PARTIAL | Dental outstanding balances, doctor entitlements, trial balance, income statement, balance sheet and general ledger. Operational/HR/insurance reports remain missing |
| Treasury/banks, insurance, HR, purchasing | MISSING | No modules beyond bank/cash GL accounts |
| MFA, object storage | MISSING | |

Test coverage: unit tests for discount, refund, commission, service-case policy and hospital time; integration tests for commission, service cases, accounting core, automatic posting, refund accounting, shifts, patient duplicate detection and the live dashboard; receipt numbering and login rate limit. Full suite: 55 passing. Windows temp-database cleanup is handled with retrying `rm` after closing the libSQL client. Browser-level verification is complete for the paths listed in the method note above; the remaining screens are API/test-verified only.
