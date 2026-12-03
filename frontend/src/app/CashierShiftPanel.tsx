import { useEffect, useState } from "react";
import { LockKeyhole, Plus, RefreshCw, Wallet } from "lucide-react";
import { api, formatMinor, parseMajorToMinor } from "../api/client";

type Shift = {
  id: string; cashier_user_id: string; currency_code: string; opening_float_minor: number; status: string;
  opened_at: string; closed_at: string | null; counted_cash_minor: number | null; expected_cash_minor: number | null;
  variance_minor: number | null; approved_by: string | null; note: string | null;
};
type Totals = {
  cashCollectedMinor: number; nonCashCollectedMinor: number; cashRefundedMinor: number; nonCashRefundedMinor: number;
  expensesMinor: number; waiverCashReturnedMinor: number; paymentCount: number; refundCount: number; expectedCashMinor: number;
};

export default function CashierShiftPanel({ token, language }: { token: string; language: "ar" | "en" }) {
  const ar = language === "ar";
  const [shift, setShift] = useState<Shift | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [openingFloat, setOpeningFloat] = useState("0");
  const [currency, setCurrency] = useState("EGP");
  const [counted, setCounted] = useState("");
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseReason, setExpenseReason] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setError("");
    try {
      const result = await api<{ shift: Shift | null; totals?: Totals }>("/api/cashier/shifts/current", {}, token);
      setShift(result.shift);
      setTotals(result.shift ? result.totals ?? null : null);
      if (result.shift) {
        setCurrency(result.shift.currency_code);
        if (result.totals) setCounted(String(result.totals.expectedCashMinor / 100));
      }
    } catch {
      setError(ar ? "تعذر تحميل حالة الوردية." : "Could not load shift state.");
    }
  }

  useEffect(() => { void load(); }, [token]);

  async function openShift() {
    const openingFloatMinor = parseMajorToMinor(openingFloat, currency);
    if (openingFloatMinor === null || openingFloatMinor < 0) {
      setError(ar ? "أدخل رصيد افتتاحي صحيح." : "Enter a valid opening float.");
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/api/cashier/shifts/open", { method: "POST", body: JSON.stringify({ openingFloatMinor, currencyCode: currency }) }, token);
      setMessage(ar ? "تم فتح الوردية." : "Shift opened.");
      await load();
    } catch {
      setError(ar ? "تعذر فتح الوردية. قد تكون هناك وردية مفتوحة بالفعل." : "Could not open the shift. An open shift may already exist.");
    } finally { setBusy(false); }
  }

  async function addExpense() {
    if (!shift) return;
    const amountMinor = parseMajorToMinor(expenseAmount, shift.currency_code);
    if (amountMinor === null || amountMinor <= 0 || expenseReason.trim().length < 3) {
      setError(ar ? "أدخل مبلغاً صحيحاً وسبباً للمصروف." : "Enter a valid amount and expense reason.");
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      await api(`/api/cashier/shifts/${shift.id}/expenses`, { method: "POST", body: JSON.stringify({ amountMinor, reason: expenseReason.trim() }) }, token);
      setExpenseAmount(""); setExpenseReason("");
      setMessage(ar ? "تم تسجيل المصروف." : "Expense recorded.");
      await load();
    } catch {
      setError(ar ? "تعذر تسجيل المصروف." : "Could not record the expense.");
    } finally { setBusy(false); }
  }

  async function closeShift() {
    if (!shift) return;
    const countedCashMinor = parseMajorToMinor(counted, shift.currency_code);
    if (countedCashMinor === null || countedCashMinor < 0) {
      setError(ar ? "أدخل المبلغ المعدود فعلياً." : "Enter the counted cash amount.");
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api<{ varianceMinor: number; expectedCashMinor: number }>(`/api/cashier/shifts/${shift.id}/close`, { method: "POST", body: JSON.stringify({ countedCashMinor, note: note.trim() || undefined }) }, token);
      setMessage(ar ? `تم إغلاق الوردية. فرق الجرد: ${formatMinor(result.varianceMinor, shift.currency_code, language)}` : `Shift closed. Variance: ${formatMinor(result.varianceMinor, shift.currency_code, language)}`);
      setShift(null); setTotals(null);
    } catch {
      setError(ar ? "تعذر إغلاق الوردية. تحقق من إغلاق كل الحركات المالية." : "Could not close the shift. Verify all cash movements are recorded.");
    } finally { setBusy(false); }
  }

  return <div className="patient-form">
    <div className="panel-title"><h2><Wallet size={16}/> {ar ? "وردية الخزنة" : "Cashier shift"}</h2><button className="secondary-action" onClick={() => void load()} disabled={busy}><RefreshCw size={14}/></button></div>
    {error && <div className="login-error">{error}</div>}
    {message && <div className="success-message">{message}</div>}
    {!shift ? <div className="patient-form-grid">
      <label>{ar ? "الرصيد الافتتاحي" : "Opening float"}<input inputMode="decimal" value={openingFloat} onChange={event => setOpeningFloat(event.target.value)} /></label>
      <label>{ar ? "العملة" : "Currency"}<select value={currency} onChange={event => setCurrency(event.target.value)}><option value="EGP">EGP</option><option value="USD">USD</option><option value="SAR">SAR</option><option value="AED">AED</option></select></label>
      <div className="form-actions" style={{ alignItems: "end" }}><button className="primary-action" onClick={() => void openShift()} disabled={busy}><Plus size={15}/>{ar ? "فتح وردية" : "Open shift"}</button></div>
    </div> : <>
      <div className="case-figures">
        <div><small>{ar ? "الرصيد الافتتاحي" : "Opening float"}</small><b>{formatMinor(shift.opening_float_minor, shift.currency_code, language)}</b></div>
        <div><small>{ar ? "النقد المحصل" : "Cash collected"}</small><b>{formatMinor(totals?.cashCollectedMinor ?? 0, shift.currency_code, language)}</b></div>
        <div className="remaining"><small>{ar ? "النقد المتوقع" : "Expected cash"}</small><b>{formatMinor(totals?.expectedCashMinor ?? 0, shift.currency_code, language)}</b></div>
      </div>
      <p className="case-sessions-line">{ar ? `${totals?.paymentCount ?? 0} دفعة · ${totals?.refundCount ?? 0} استرداد · مصروفات ${formatMinor(totals?.expensesMinor ?? 0, shift.currency_code, language)} · مرتجع تنازلات ${formatMinor(totals?.waiverCashReturnedMinor ?? 0, shift.currency_code, language)}` : `${totals?.paymentCount ?? 0} payments · ${totals?.refundCount ?? 0} refunds · expenses ${formatMinor(totals?.expensesMinor ?? 0, shift.currency_code, language)} · waiver cash ${formatMinor(totals?.waiverCashReturnedMinor ?? 0, shift.currency_code, language)}`}</p>
      <div className="patient-form-grid">
        <label>{ar ? "مصروف نقدي" : "Cash expense"}<input inputMode="decimal" value={expenseAmount} onChange={event => setExpenseAmount(event.target.value)} /></label>
        <label>{ar ? "سبب المصروف" : "Expense reason"}<input value={expenseReason} onChange={event => setExpenseReason(event.target.value)} maxLength={500} /></label>
        <div className="form-actions" style={{ alignItems: "end" }}><button className="secondary-action" onClick={() => void addExpense()} disabled={busy}><Plus size={15}/>{ar ? "تسجيل المصروف" : "Record expense"}</button></div>
      </div>
      <div className="patient-form-grid">
        <label>{ar ? "النقد المعدود فعلياً" : "Counted cash"}<input inputMode="decimal" value={counted} onChange={event => setCounted(event.target.value)} /></label>
        <label>{ar ? "ملاحظة الإغلاق" : "Closing note"}<input value={note} onChange={event => setNote(event.target.value)} maxLength={1000} /></label>
        <div className="form-actions" style={{ alignItems: "end" }}><button className="primary-action" onClick={() => void closeShift()} disabled={busy}><LockKeyhole size={15}/>{ar ? "إغلاق الوردية" : "Close shift"}</button></div>
      </div>
      <small>{ar ? "لا يمكن التحصيل أو الاسترداد أو تنفيذ تنازل دون وردية مفتوحة. تُعتمد الوردية لاحقاً من المالية." : "Payments, refunds and waivers require an open shift. Finance approves the closed shift afterwards."}</small>
    </>}
  </div>;
}
