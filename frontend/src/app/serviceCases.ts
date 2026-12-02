export type Language = "ar" | "en";
export type SessionStatus = "scheduled" | "attended" | "in_progress" | "completed" | "postponed" | "cancelled";
export type FinancialState = "unpaid" | "partially_paid" | "paid";

export type CaseSummary = {
  caseId: string; caseNumber: number; invoiceId: string;
  patient: { name: string; mrn: string; phone: string | null };
  clinic: string; provider: string; service: string; currencyCode: string;
  totalMinor: number; paidMinor: number; remainingMinor: number; financialState: FinancialState;
  plannedSessions: number | null; completedSessions: number; totalSessions: number; remainingSessions: number | null;
  firstSessionAt: string | null; lastSessionAt: string | null; lastPaymentAt: string | null; createdAt: string;
};
export type CaseSession = { id: string; session_number: number; status: SessionStatus; visit_number: string; queue_number: string; visit_status: string; created_at: string };
export type CasePayment = { payment_number: string; amount_minor: number; method: string; collected_at: string; physical_receipt_sequence: number | null };
export type CaseDetail = CaseSummary & { sessions: CaseSession[]; payments: CasePayment[] };

export const frontDeskRoles = ["system_admin", "reception"];
export const cashierRoles = ["system_admin", "cashier"];
export const reportRoles = ["system_admin", "finance", "auditor", "medical_director"];

const sessionLabels: Record<SessionStatus, [string, string]> = {
  scheduled: ["مجدولة", "Scheduled"], attended: ["حضر المريض", "Attended"], in_progress: ["قيد التنفيذ", "In progress"],
  completed: ["مكتملة", "Completed"], postponed: ["مؤجلة", "Postponed"], cancelled: ["ملغاة", "Cancelled"],
};
const financialLabels: Record<FinancialState, [string, string]> = {
  unpaid: ["غير مدفوعة", "Unpaid"], partially_paid: ["مدفوعة جزئيًا", "Partially paid"], paid: ["مسددة بالكامل", "Paid in full"],
};
const methodLabels: Record<string, [string, string]> = {
  cash: ["نقدي", "Cash"], card: ["بطاقة", "Card"], bank_transfer: ["تحويل بنكي", "Bank transfer"], other: ["أخرى", "Other"],
};
const errorLabels: Record<string, [string, string]> = {
  amount_exceeds_remaining_balance: ["المبلغ أكبر من المتبقي على الخدمة", "Amount is larger than the remaining balance"],
  open_session_exists: ["توجد جلسة مفتوحة. أنهِها أو أجّلها قبل فتح جلسة جديدة", "An open session exists. Complete or postpone it first"],
  all_planned_sessions_used: ["استُخدمت كل الجلسات المخططة", "All planned sessions are used"],
  session_visit_not_paid: ["حصّل دفعة على الخدمة قبل بدء الجلسة", "Collect a payment before starting the session"],
  session_transition_not_allowed: ["لا يمكن نقل الجلسة إلى هذه الحالة", "The session cannot move to that status"],
  receipt_book_not_assigned_or_inactive: ["دفتر الإيصالات غير مخصص لك أو غير نشط", "Receipt book is not assigned to you or is inactive"],
  receipt_book_exhausted: ["انتهت أوراق دفتر الإيصالات", "The receipt book has no pages left"],
  idempotency_key_reused_with_different_payment: ["أعد المحاولة بعد تحديث الصفحة", "Reload the page and try again"],
  forbidden: ["ليس لديك صلاحية لهذا الإجراء", "You do not have permission for this action"],
};

export const sessionLabel = (status: SessionStatus, language: Language) => sessionLabels[status][language === "ar" ? 0 : 1];
export const financialLabel = (state: FinancialState, language: Language) => financialLabels[state][language === "ar" ? 0 : 1];
export const methodLabel = (method: string, language: Language) => (methodLabels[method] ?? [method, method])[language === "ar" ? 0 : 1];

export function errorText(error: unknown, language: Language): string {
  const code = error instanceof Error ? error.message : "";
  const known = errorLabels[code];
  if (known) return known[language === "ar" ? 0 : 1];
  return language === "ar" ? "تعذر تنفيذ العملية. راجع البيانات وحاول مرة أخرى." : "The operation failed. Check the details and try again.";
}

export function toCsv(rows: string[][]): string {
  const cell = (value: string) => {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return "﻿" + rows.map(row => row.map(cell).join(",")).join("\r\n");
}
