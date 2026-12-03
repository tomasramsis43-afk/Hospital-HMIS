# Feature status (audit phase 1)

Method: code reading of main @ d3df257 plus local typecheck/tests (41 passing on this branch). Nothing below is DONE until exercised UI -> API -> database. Statuses: DONE / PARTIAL / MISSING / FAILING / BLOCKED / NOT_VERIFIED.

| Area | Status | Evidence / gap |
|---|---|---|
| Auth (JWT, scrypt, lockout, bootstrap) | PARTIAL | Implemented. Missing MFA, password reset, session revocation, permission matrix |
| Patients, reception, daily queue numbers | PARTIAL | Implemented. Missing duplicate detection and merge |
| Cashier collection and receipts | PARTIAL | Implemented with idempotency. Paper receipt book number is auto-assigned, not entered by the cashier (spec 7.2 differs). Missing shift close-out |
| Refunds | PARTIAL | Request, approval, payout. Payout receipt UI missing |
| Doctor commission rules | PARTIAL | Rules with effective dates, immutable per-invoice snapshot |
| Doctor waiver | PARTIAL | API complete. Not supported for service cases (dental). No UI verification |
| Dental installments | PARTIAL | API and screens exist. Not exercised in a browser. Refunds blocked |
| Emergency, inpatient | PARTIAL | Connected screens. Clinical validation outstanding |
| Lab, radiology, pharmacy | PARTIAL | Structured entry only. No drug catalog or receiving, no file upload |
| General inventory | PARTIAL | Ledger and transfers. No purchasing or valuation |
| Reports | PARTIAL | Dental outstanding balances and doctor entitlements only |
| Accounting/GL, treasury/banks, insurance, HR | MISSING | No module or migration |
| MFA, object storage | MISSING | |

Test coverage: unit tests for discount, refund, commission, service-case policy; integration tests for commission and service cases; receipt numbering; login rate limit. No tests yet for cashier concurrency at API level beyond service cases, refunds end to end, inpatient, inventory.
