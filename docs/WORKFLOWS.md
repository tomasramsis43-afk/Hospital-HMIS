# Core workflow rules

## Outpatient visit and cashier
1. Reception identifies or registers the patient and prepares the visit.
2. Reception assigns the exact clinic, named provider, service, and queue number before sending the invoice to cashier.
3. The backend calculates price and permitted discount; discount reason is mandatory.
4. Cashier sees the finalized invoice and collects only. Cashier cannot edit clinic, provider, service, price, or discount.
5. Payment posting must be atomic and idempotent. Only after confirmed payment does the visit become eligible for the clinic queue.
6. Cashier prints the patient receipt. Internal receipt-book ID and physical sequence must never appear on the patient-facing receipt.
7. Reprints must not create another payment, visit, or queue number.

## Refunds
Reception creates a refund request; cashier executes an approved refund only. Never mutate or delete the original invoice/payment. Refund totals must not exceed the net amount paid. Service already delivered requires additional authorized clinical/financial review according to hospital policy.

## Clinician paper-first process
Clinicians and nurses do not use the system directly. Authorized medical-records staff enter paper source documents, preserving original author, source-document date, entry operator, scan attachment, review status, and amendment history. Administrative staff must never invent or approve clinical decisions on behalf of a clinician.

## Emergency
Emergency registration and care must not be blocked by payment collection. The triage protocol is a hospital-approved configuration, not a hard-coded assumption.
