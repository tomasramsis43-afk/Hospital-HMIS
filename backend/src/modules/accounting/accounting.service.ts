import type { Transaction } from "../../infrastructure/database/client.js";
import { randomUUID } from "node:crypto";

/**
 * Double-entry accounting core.
 *
 * Every automatic posting is keyed by (source_type, source_id) so a retried
 * cashier/refund/waiver operation can never post twice. Entries are inserted
 * as drafts, their lines are added, and only then posted; database triggers
 * verify that a posted entry is balanced, uses postable accounts and falls in
 * an open accounting period. Posted entries are immutable and are corrected
 * only by a reversal entry.
 */

export const ACCOUNT_ID = {
  CASH: "acc-1110",
  BANK: "acc-1120",
  DOCTOR_DUES: "acc-2140",
  CONSULTATION_REVENUE: "acc-4110",
  PROCEDURE_REVENUE: "acc-4120",
  LAB_REVENUE: "acc-4130",
  RADIOLOGY_REVENUE: "acc-4140",
  PHARMACY_REVENUE: "acc-4150",
  INPATIENT_REVENUE: "acc-4160",
  COST_OF_SERVICES: "acc-5100",
  OPERATING_EXPENSES: "acc-5300",
} as const;

export type JournalLineInput = {
  accountId: string;
  debitMinor?: number;
  creditMinor?: number;
  memo?: string | null;
};

export type PostEntryInput = {
  entryDate: string;
  description: string;
  currencyCode: string;
  createdBy: string;
  lines: JournalLineInput[];
  sourceType?: string | null;
  sourceId?: string | null;
  reversesEntryId?: string | null;
};

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function assertMoney(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative safe integer`);
}

function assertEntryDate(value: string): void {
  if (!datePattern.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new RangeError("entry_date_invalid");
  }
}

/**
 * Return the accounting period containing the date, creating a calendar-month
 * period when none exists. A closed period is returned rather than replaced so
 * the database posting trigger rejects the entry instead of silently reopening
 * a closed period.
 */
export async function ensureAccountingPeriod(tx: Transaction, entryDate: string): Promise<string> {
  assertEntryDate(entryDate);
  const existing = await tx.execute({
    sql: "SELECT id FROM accounting_periods WHERE ? BETWEEN start_date AND end_date LIMIT 1",
    args: [entryDate],
  });
  if (existing.rows.length) return String(existing.rows[0].id);

  const month = entryDate.slice(0, 7);
  const [year, monthNumber] = month.split("-").map(Number);
  const startDate = `${month}-01`;
  // Date.UTC(year, month, 0) returns the last day of `month` (0-indexed in JS Date).
  // monthNumber is 1-based (January=1), so Date.UTC(year, monthNumber, 0) gives last day of that month.
  const endDate = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const id = `period-${month}`;
  try {
    await tx.execute({
      sql: "INSERT INTO accounting_periods(id,start_date,end_date) VALUES(?,?,?)",
      args: [id, startDate, endDate],
    });
  } catch {
    // A concurrent transaction may have created the same period first.
    const raced = await tx.execute({
      sql: "SELECT id FROM accounting_periods WHERE ? BETWEEN start_date AND end_date LIMIT 1",
      args: [entryDate],
    });
    if (!raced.rows.length) throw new Error("accounting_period_creation_failed");
    return String(raced.rows[0].id);
  }
  return id;
}

function normalizeLines(lines: JournalLineInput[]): { accountId: string; debitMinor: number; creditMinor: number; memo: string | null }[] {
  if (!Array.isArray(lines) || lines.length < 2) throw new RangeError("journal_entry_requires_at_least_two_lines");
  if (lines.length > 100) throw new RangeError("journal_entry_has_too_many_lines");
  return lines.map((line, index) => {
    const debit = line.debitMinor ?? 0;
    const credit = line.creditMinor ?? 0;
    assertMoney(debit, `line_${index + 1}_debit`);
    assertMoney(credit, `line_${index + 1}_credit`);
    if ((debit > 0 && credit > 0) || (debit === 0 && credit === 0)) {
      throw new RangeError("each_journal_line_must_have_exactly_one_positive_side");
    }
    return { accountId: line.accountId, debitMinor: debit, creditMinor: credit, memo: line.memo?.trim() || null };
  });
}

/**
 * Post a balanced journal entry inside the caller's existing transaction.
 * Returns the existing entry id when the same business event was already posted.
 */
export async function postJournalEntry(tx: Transaction, input: PostEntryInput): Promise<string> {
  if (!input.description?.trim()) throw new RangeError("journal_description_required");
  assertEntryDate(input.entryDate);
  if (!/^[A-Z]{3}$/.test(input.currencyCode)) throw new RangeError("journal_currency_invalid");

  if (input.sourceType && input.sourceId) {
    const existing = await tx.execute({
      sql: "SELECT id FROM journal_entries WHERE source_type=? AND source_id=?",
      args: [input.sourceType, input.sourceId],
    });
    if (existing.rows.length) return String(existing.rows[0].id);
  }

  const lines = normalizeLines(input.lines);
  const totalDebit = lines.reduce((sum, line) => sum + line.debitMinor, 0);
  const totalCredit = lines.reduce((sum, line) => sum + line.creditMinor, 0);
  if (totalDebit !== totalCredit) throw new RangeError("journal_entry_is_not_balanced");
  if (totalDebit <= 0) throw new RangeError("journal_entry_has_no_amount");

  const periodId = await ensureAccountingPeriod(tx, input.entryDate);
  const counter = await tx.execute("UPDATE journal_entry_counter SET last_number=last_number+1 WHERE id=1 RETURNING last_number");
  const entryNumber = Number(counter.rows[0]?.last_number);
  if (!Number.isSafeInteger(entryNumber) || entryNumber <= 0) throw new Error("journal_entry_number_allocation_failed");

  const entryId = randomUUID();
  await tx.execute({
    sql: `INSERT INTO journal_entries(id,entry_number,entry_date,period_id,description,source_type,source_id,currency_code,status,reverses_entry_id,created_by)
      VALUES(?,?,?,?,?,?,?,?,'draft',?,?)`,
    args: [
      entryId, entryNumber, input.entryDate, periodId, input.description.trim(),
      input.sourceType ?? null, input.sourceId ?? null, input.currencyCode,
      input.reversesEntryId ?? null, input.createdBy,
    ],
  });

  let lineNumber = 0;
  for (const line of lines) {
    lineNumber += 1;
    await tx.execute({
      sql: "INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor,memo) VALUES(?,?,?,?,?,?,?)",
      args: [randomUUID(), entryId, lineNumber, line.accountId, line.debitMinor, line.creditMinor, line.memo],
    });
  }

  const posted = await tx.execute({
    sql: `UPDATE journal_entries SET status='posted',posted_by=?,posted_at=hmis_now()
      WHERE id=? AND status='draft'`,
    args: [input.createdBy, entryId],
  });
  if (posted.rowsAffected !== 1) throw new Error("journal_entry_post_failed");
  return entryId;
}

export async function reverseJournalEntry(tx: Transaction, input: {
  entryId: string;
  entryDate: string;
  createdBy: string;
  description?: string;
}): Promise<string> {
  const original = await tx.execute({
    sql: "SELECT id,entry_number,currency_code,status,reverses_entry_id FROM journal_entries WHERE id=?",
    args: [input.entryId],
  });
  if (!original.rows.length) throw new Error("journal_entry_not_found");
  const row = original.rows[0];
  if (String(row.status) !== "posted") throw new Error("journal_entry_not_posted_or_already_reversed");
  if (row.reverses_entry_id !== null) throw new Error("cannot_reverse_a_reversal_entry");

  const already = await tx.execute({ sql: "SELECT id FROM journal_entries WHERE reverses_entry_id=?", args: [input.entryId] });
  if (already.rows.length) throw new Error("journal_entry_already_reversed");

  const lines = await tx.execute({
    sql: "SELECT account_id,debit_minor,credit_minor,memo FROM journal_lines WHERE entry_id=? ORDER BY line_number",
    args: [input.entryId],
  });
  const reversalId = await postJournalEntry(tx, {
    entryDate: input.entryDate,
    description: input.description?.trim() || `عكس القيد رقم ${row.entry_number} / Reversal of entry ${row.entry_number}`,
    currencyCode: String(row.currency_code),
    createdBy: input.createdBy,
    reversesEntryId: input.entryId,
    lines: lines.rows.map(line => ({
      accountId: String(line.account_id),
      debitMinor: Number(line.credit_minor),
      creditMinor: Number(line.debit_minor),
      memo: line.memo === null ? null : String(line.memo),
    })),
  });

  const updated = await tx.execute({
    sql: "UPDATE journal_entries SET status='reversed' WHERE id=? AND status='posted'",
    args: [input.entryId],
  });
  if (updated.rowsAffected !== 1) throw new Error("journal_entry_reversal_state_conflict");
  return reversalId;
}

export function cashAccountForMethod(method: string): string {
  return method === "cash" || method === "other" ? ACCOUNT_ID.CASH : ACCOUNT_ID.BANK;
}

export function revenueAccountForService(serviceCode: string | null | undefined, isServiceCase: boolean): string {
  const code = (serviceCode ?? "").toUpperCase();
  if (code.includes("LAB")) return ACCOUNT_ID.LAB_REVENUE;
  if (code.includes("RAD") || code.includes("XRAY") || code.includes("SCAN")) return ACCOUNT_ID.RADIOLOGY_REVENUE;
  if (code.includes("PHARM") || code.includes("DRUG")) return ACCOUNT_ID.PHARMACY_REVENUE;
  if (code.startsWith("IP") || code.includes("ADMIT") || code.includes("WARD")) return ACCOUNT_ID.INPATIENT_REVENUE;
  if (isServiceCase || code.includes("DENT") || code.includes("PROC") || code.includes("SURG")) return ACCOUNT_ID.PROCEDURE_REVENUE;
  return ACCOUNT_ID.CONSULTATION_REVENUE;
}

export async function postPaymentCollected(tx: Transaction, input: {
  paymentId: string;
  invoiceId: string;
  amountMinor: number;
  method: string;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
  serviceCode?: string | null;
  isServiceCase: boolean;
  description?: string;
}): Promise<string> {
  const revenueAccount = revenueAccountForService(input.serviceCode, input.isServiceCase);
  return postJournalEntry(tx, {
    sourceType: "payment",
    sourceId: input.paymentId,
    entryDate: input.entryDate,
    description: input.description ?? `تحصيل فاتورة ${input.invoiceId} / Patient payment`,
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: cashAccountForMethod(input.method), debitMinor: input.amountMinor, memo: "المبلغ المحصل" },
      { accountId: revenueAccount, creditMinor: input.amountMinor, memo: "إيراد خدمة" },
    ],
  });
}

export async function postRefundPaid(tx: Transaction, input: {
  refundPaymentId: string;
  amountMinor: number;
  method: string;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
  serviceCode?: string | null;
  isServiceCase: boolean;
  description?: string;
}): Promise<string> {
  const revenueAccount = revenueAccountForService(input.serviceCode, input.isServiceCase);
  return postJournalEntry(tx, {
    sourceType: "refund_payment",
    sourceId: input.refundPaymentId,
    entryDate: input.entryDate,
    description: input.description ?? "رد مبلغ للمريض / Patient refund",
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: revenueAccount, debitMinor: input.amountMinor, memo: "إلغاء إيراد" },
      { accountId: cashAccountForMethod(input.method), creditMinor: input.amountMinor, memo: "مبلغ مردود" },
    ],
  });
}

export async function postInvoiceCommissionAccrual(tx: Transaction, input: {
  invoiceId: string;
  doctorShareMinor: number;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
}): Promise<void> {
  if (input.doctorShareMinor <= 0) return;
  await postJournalEntry(tx, {
    sourceType: "invoice_commission",
    sourceId: input.invoiceId,
    entryDate: input.entryDate,
    description: "استحقاق طبيب على فاتورة / Doctor entitlement accrual",
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: ACCOUNT_ID.COST_OF_SERVICES, debitMinor: input.doctorShareMinor, memo: "تكلفة استحقاق الطبيب" },
      { accountId: ACCOUNT_ID.DOCTOR_DUES, creditMinor: input.doctorShareMinor, memo: "مستحق للطبيب" },
    ],
  });
}

export async function postDoctorWaiverExecution(tx: Transaction, input: {
  waiverId: string;
  originalAmountMinor: number;
  hospitalShareMinor: number;
  waivedMinor: number;
  method: string;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
  serviceCode?: string | null;
}): Promise<void> {
  const revenueAccount = revenueAccountForService(input.serviceCode, false);
  const cashAccount = cashAccountForMethod(input.method);

  await postJournalEntry(tx, {
    sourceType: "waiver_reversal",
    sourceId: input.waiverId,
    entryDate: input.entryDate,
    description: "عكس إيصال سابق لتنازل الطبيب / Reverse original receipt",
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: revenueAccount, debitMinor: input.originalAmountMinor, memo: "عكس إيراد" },
      { accountId: cashAccount, creditMinor: input.originalAmountMinor, memo: "رد للمريض" },
    ],
  });

  if (input.hospitalShareMinor > 0) {
    await postJournalEntry(tx, {
      sourceType: "waiver_replacement",
      sourceId: input.waiverId,
      entryDate: input.entryDate,
      description: "إيصال جديد بنصيب المستشفى / Replacement hospital-share receipt",
      currencyCode: input.currencyCode,
      createdBy: input.createdBy,
      lines: [
        { accountId: cashAccount, debitMinor: input.hospitalShareMinor, memo: "تحصيل جديد" },
        { accountId: revenueAccount, creditMinor: input.hospitalShareMinor, memo: "إيراد المستشفى" },
      ],
    });
  }

  if (input.waivedMinor > 0) {
    await postJournalEntry(tx, {
      sourceType: "waiver_commission_reversal",
      sourceId: input.waiverId,
      entryDate: input.entryDate,
      description: "إلغاء استحقاق الطبيب المتنازل عنه / Reverse waived doctor accrual",
      currencyCode: input.currencyCode,
      createdBy: input.createdBy,
      lines: [
        { accountId: ACCOUNT_ID.DOCTOR_DUES, debitMinor: input.waivedMinor, memo: "إلغاء مستحق الطبيب" },
        { accountId: ACCOUNT_ID.COST_OF_SERVICES, creditMinor: input.waivedMinor, memo: "عكس تكلفة" },
      ],
    });
  }
}

export async function postRefundCommissionReversal(tx: Transaction, input: {
  invoiceId: string;
  refundPaymentId: string;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
}): Promise<void> {
  const info = await tx.execute({
    sql: `SELECT ic.basis_amount_minor,ic.doctor_share_minor,
      (SELECT COALESCE(SUM(rp.amount_minor),0) FROM refund_payments rp JOIN refund_requests rr ON rr.id=rp.refund_request_id WHERE rr.invoice_id=?) AS refunded_minor
      FROM invoice_commissions ic WHERE ic.invoice_id=?`,
    args: [input.invoiceId, input.invoiceId],
  });
  if (!info.rows.length) return;
  const basis = Number(info.rows[0].basis_amount_minor);
  const doctorShare = Number(info.rows[0].doctor_share_minor);
  const refunded = Number(info.rows[0].refunded_minor);
  if (basis <= 0 || doctorShare <= 0 || refunded <= 0) return;

  // Reverse the doctor entitlement in proportion to the refunded amount. On a
  // full refund this reaches the entire share; the prior-reversal lookup keeps
  // the operation correct across several partial refunds.
  const target = Math.min(doctorShare, Math.floor((doctorShare * Math.min(refunded, basis)) / basis));
  const prior = await tx.execute({
    sql: `SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS reversed_minor
      FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
      WHERE e.source_type='refund_commission' AND e.status='posted' AND l.account_id=?
        AND e.source_id IN (SELECT rp.id FROM refund_payments rp JOIN refund_requests rr ON rr.id=rp.refund_request_id WHERE rr.invoice_id=?)`,
    args: [ACCOUNT_ID.DOCTOR_DUES, input.invoiceId],
  });
  const delta = target - Number(prior.rows[0]?.reversed_minor ?? 0);
  if (delta <= 0) return;
  await postJournalEntry(tx, {
    sourceType: "refund_commission",
    sourceId: input.refundPaymentId,
    entryDate: input.entryDate,
    description: "عكس استحقاق الطبيب بسبب استرداد / Reverse doctor accrual on refund",
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: ACCOUNT_ID.DOCTOR_DUES, debitMinor: delta, memo: "إلغاء مستحق الطبيب" },
      { accountId: ACCOUNT_ID.COST_OF_SERVICES, creditMinor: delta, memo: "عكس تكلفة الخدمة" },
    ],
  });
}

export async function postShiftExpense(tx: Transaction, input: {
  expenseId: string;
  amountMinor: number;
  currencyCode: string;
  entryDate: string;
  createdBy: string;
}): Promise<void> {
  await postJournalEntry(tx, {
    sourceType: "cashier_shift_expense",
    sourceId: input.expenseId,
    entryDate: input.entryDate,
    description: "مصروف وردية كاشير / Cashier shift expense",
    currencyCode: input.currencyCode,
    createdBy: input.createdBy,
    lines: [
      { accountId: ACCOUNT_ID.OPERATING_EXPENSES, debitMinor: input.amountMinor, memo: "مصروف تشغيلي" },
      { accountId: ACCOUNT_ID.CASH, creditMinor: input.amountMinor, memo: "نقدية خارجة" },
    ],
  });
}

