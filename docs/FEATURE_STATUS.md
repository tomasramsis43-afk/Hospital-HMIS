# Feature status (audit phase 2)

Method: code reading, API-to-database integration tests, backend typecheck, and a production frontend build on branch `feat/accounting-shifts-dashboard` (55 backend tests passing). Statuses: DONE / PARTIAL / MISSING / FAILING / BLOCKED / NOT_VERIFIED. A feature is DONE only after it has been exercised through the real UI, API, and database; the items below marked PARTIAL have backend and/or UI work but still need browser verification.

| Area | Status | Evidence / gap |
|---|---|---|
| Auth (JWT, scrypt, lockout, bootstrap) | PARTIAL | Implemented. Missing MFA, password reset, session revocation, permission matrix |
| Patients, reception, daily queue numbers | PARTIAL | Duplicate detection by national ID/phone/name+DOB, hashed national ID, address and emergency contact fields, and an audited merge endpoint are implemented and tested at API level. Registration UI includes duplicate review. Merge UI and browser verification are still missing |
| Cashier collection and receipts | PARTIAL | Idempotent collection, paper receipt book sequence, and automatic balanced GL posting. Requires an open cashier shift. Shift open/expense/close UI added; browser verification pending |
| Cashier shifts and cash reconciliation | PARTIAL | Open/current/expense/close/approve/report APIs enforce one open shift per cashier, expected-cash calculation, zero/positive variance capture, and independent finance approval. Integration-tested; UI added but not browser-tested |
| Refunds | PARTIAL | Request, approval, payout, shift linkage, GL reversal posting and proportional reversal of the doctor entitlement (exact catch-up on a full refund). Payout receipt UI still missing |
| Doctor commission rules | PARTIAL | Rules with effective dates, immutable per-invoice snapshot, and GL doctor-dues accrual at invoice creation |
| Doctor waiver | PARTIAL | Reverses the original receipt, issues a hospital-share receipt, returns the doctor share, links the shift, and posts balanced reversal entries. Not supported for service cases |
| Dental installments | PARTIAL | API and screens exist; seats and partial payments are integration-tested. Refunds remain blocked |
| Emergency, inpatient | PARTIAL | Connected screens. Clinical validation outstanding |
| Lab, radiology, pharmacy | PARTIAL | Structured entry only. No drug catalog or receiving, no file upload |
| General inventory | PARTIAL | Ledger and transfers. No purchasing or valuation |
| Accounting / GL | PARTIAL | Chart of accounts, non-overlapping monthly periods, immutable balanced journal, reversal-only correction rules, automatic posting for invoice commission accrual, cashier payments, refunds, waivers and shift expenses, plus trial balance, income statement, balance sheet, ledger and journal APIs. Finance UI covers trial balance, income statement, journal drill-down, manual entries and period close. Treasury/banks, payroll, procurement and insurance postings are not connected |
| Dashboard | PARTIAL | `/api/dashboard/summary` returns live visits, waiting queue, collections, active patients, pending refunds and audited activity. The overview UI reads this API instead of placeholders. Integration-tested; browser verification pending |
| Reports | PARTIAL | Dental outstanding balances, doctor entitlements, trial balance, income statement, balance sheet and general ledger. Operational/HR/insurance reports remain missing |
| Treasury/banks, insurance, HR, purchasing | MISSING | No modules beyond bank/cash GL accounts |
| MFA, object storage | MISSING | |

Test coverage: unit tests for discount, refund, commission, service-case policy and hospital time; integration tests for commission, service cases, accounting core, automatic posting, refund accounting, shifts, patient duplicate detection and the live dashboard; receipt numbering and login rate limit. Full suite: 55 passing. Windows temp-database cleanup is handled with retrying `rm` after closing the libSQL client. Browser-level UI verification is still outstanding.
