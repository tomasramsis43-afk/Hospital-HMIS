import { useCallback, useEffect, useState } from "react";
import { api, formatMinor, formatMinorInput, parseMajorToMinor } from "../api/client";
import ReceiptPaper from "./ReceiptPaper";
import type { Receipt } from "./ReceiptPaper";
import { cashierRoles, errorText, financialLabel, frontDeskRoles, methodLabel, sessionLabel } from "./serviceCases";
import type { CaseDetail, Language, SessionStatus } from "./serviceCases";

type Book = { id: string; book_code: string; sequence_from: number; sequence_to: number; last_used_sequence: number | null };
const sessionActions: Partial<Record<SessionStatus, SessionStatus[]>> = {
  attended: ["in_progress", "postponed", "cancelled"],
  in_progress: ["completed", "postponed"],
};
const actionLabels: Record<string, [string, string]> = {
  in_progress: ["بدء الجلسة", "Start"], completed: ["إنهاء", "Complete"], postponed: ["تأجيل", "Postpone"], cancelled: ["إلغاء", "Cancel"],
};
const closing: SessionStatus[] = ["postponed", "cancelled"];

export default function ServiceCaseDetail({ token, language, role, caseId, onChanged }: { token: string; language: Language; role: string; caseId: string; onChanged: () => void }) {
  const ar = language === "ar";
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [books, setBooks] = useState<Book[]>([]);
  const [book, setBook] = useState("");
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const canCollect = cashierRoles.includes(role);
  const isFrontDesk = frontDeskRoles.includes(role);
  const canChangeSession = isFrontDesk || role === "medical_director";

  const load = useCallback(async () => {
    try { setDetail(await api<CaseDetail>(`/api/service-cases/${caseId}`, {}, token)); setError(""); }
    catch (error) { setError(errorText(error, language)); }
  }, [caseId, token, language]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!canCollect) return;
    void api<{ items: Book[] }>("/api/cashier/receipt-books", {}, token).then(result => {
      setBooks(result.items);
      setBook(current => current || result.items[0]?.id || "");
    }).catch(error => setError(errorText(error, language)));
  }, [canCollect, token, language]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await action(); await load(); onChanged(); }
    catch (error) { setError(errorText(error, language)); }
    finally { setBusy(false); }
  }

  const addSession = () => run(() => api(`/api/service-cases/${caseId}/sessions`, { method: "POST" }, token));
  const changeStatus = (sessionId: string, status: SessionStatus) => {
    if (closing.includes(status) && !window.confirm(ar ? "تأكيد الإجراء؟ لا يمكن التراجع عنه." : "Confirm? This cannot be undone.")) return;
    return run(() => api(`/api/service-case-sessions/${sessionId}/status`, { method: "PATCH", body: JSON.stringify({ status }) }, token));
  };

  async function collect() {
    if (!detail) return;
    const amountMinor = parseMajorToMinor(amount, detail.currencyCode);
    if (amountMinor === null || amountMinor <= 0) { setError(ar ? "أدخل مبلغًا صحيحًا" : "Enter a valid amount"); return; }
    setBusy(true); setError("");
    try {
      const result = await api<Receipt>("/api/cashier/payments", {
        method: "POST",
        body: JSON.stringify({ invoiceId: detail.invoiceId, amountMinor, method, receiptBookId: book, idempotencyKey: paymentKey }),
      }, token);
      setReceipt(result); setAmount(""); setPaymentKey(crypto.randomUUID());
      await load(); onChanged();
    } catch (error) { setError(errorText(error, language)); }
    finally { setBusy(false); }
  }

  if (receipt) return <ReceiptPaper receipt={receipt} language={language} backLabel={ar ? "العودة للخدمة" : "Back to service"} onBack={() => setReceipt(null)} />;
  if (!detail) return error ? <div className="login-error">{error}</div> : null;

  const money = (value: number) => formatMinor(value, detail.currencyCode, language);
  const sessionsLine = detail.plannedSessions === null
    ? (ar ? `${detail.completedSessions} جلسة مكتملة` : `${detail.completedSessions} sessions completed`)
    : (ar ? `${detail.completedSessions} من ${detail.plannedSessions} جلسات مكتملة` : `${detail.completedSessions} of ${detail.plannedSessions} sessions completed`);

  return <article className="patient-form case-detail">
    {error && <div className="login-error">{error}</div>}
    <header className="case-head">
      <div><h2>{ar ? "مرجع الخدمة" : "Service reference"} {detail.caseNumber}</h2><p>{detail.patient.name} - {detail.patient.mrn}</p><p>{detail.service} - {detail.clinic} - {detail.provider}</p></div>
      <span className={`state-pill ${detail.financialState}`}>{financialLabel(detail.financialState, language)}</span>
    </header>
    <div className="case-figures">
      <div><small>{ar ? "إجمالي الخدمة" : "Total"}</small><b>{money(detail.totalMinor)}</b></div>
      <div><small>{ar ? "المدفوع" : "Paid"}</small><b>{money(detail.paidMinor)}</b></div>
      <div className="remaining"><small>{ar ? "المتبقي" : "Remaining"}</small><b>{money(detail.remainingMinor)}</b></div>
    </div>
    <p className="case-sessions-line">{sessionsLine}</p>

    <h3>{ar ? "الجلسات" : "Sessions"}</h3>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>#</th><th>{ar ? "الحالة" : "Status"}</th><th>{ar ? "الزيارة" : "Visit"}</th><th>{ar ? "الدور" : "Queue"}</th><th>{ar ? "التاريخ" : "Date"}</th><th>{ar ? "الإجراء" : "Action"}</th></tr></thead>
      <tbody>{detail.sessions.map(session => <tr key={session.id}>
        <td>{session.session_number}</td><td>{sessionLabel(session.status, language)}</td><td>{session.visit_number}</td><td>{session.queue_number}</td>
        <td>{new Date(session.created_at).toLocaleDateString(ar ? "ar" : "en")}</td>
        <td className="row-actions">{canChangeSession && (sessionActions[session.status] ?? []).map(next => <button key={next} className="secondary-action" disabled={busy} onClick={() => void changeStatus(session.id, next)}>{actionLabels[next][ar ? 0 : 1]}</button>)}</td>
      </tr>)}</tbody></table></div>
    {isFrontDesk && <div className="form-actions"><button className="secondary-action" disabled={busy} onClick={() => void addSession()}>{ar ? "تسجيل حضور جلسة جديدة" : "Register next session"}</button></div>}

    <h3>{ar ? "الدفعات" : "Payments"}</h3>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar ? "الإيصال" : "Receipt"}</th><th>{ar ? "المبلغ" : "Amount"}</th><th>{ar ? "الطريقة" : "Method"}</th><th>{ar ? "الوقت" : "Time"}</th>{canCollect && <th>{ar ? "رقم الدفتر" : "Book no."}</th>}</tr></thead>
      <tbody>{detail.payments.map(payment => <tr key={payment.payment_number}>
        <td>{payment.payment_number}</td><td>{money(payment.amount_minor)}</td><td>{methodLabel(payment.method, language)}</td><td>{new Date(payment.collected_at).toLocaleString(ar ? "ar" : "en")}</td>
        {canCollect && <td>{payment.physical_receipt_sequence}</td>}
      </tr>)}{!detail.payments.length && <tr><td colSpan={canCollect ? 5 : 4} className="empty-table">{ar ? "لا توجد دفعات بعد" : "No payments yet"}</td></tr>}</tbody></table></div>

    {canCollect && detail.remainingMinor > 0 && <div className="case-collect">
      <h3>{ar ? "تحصيل دفعة" : "Collect a payment"}</h3>
      <div className="patient-form-grid">
        <label>{ar ? "المبلغ" : "Amount"}<input inputMode="decimal" value={amount} onChange={event => { setAmount(event.target.value); setPaymentKey(crypto.randomUUID()); }} /></label>
        <label>{ar ? "دفتر الإيصالات الورقي" : "Paper receipt book"}<select value={book} onChange={event => setBook(event.target.value)}><option value="">{ar ? "اختر الدفتر" : "Select book"}</option>{books.map(item => <option key={item.id} value={item.id}>{item.book_code} ({item.last_used_sequence ?? item.sequence_from - 1}/{item.sequence_to})</option>)}</select></label>
        <label>{ar ? "طريقة الدفع" : "Payment method"}<select value={method} onChange={event => setMethod(event.target.value)}>{["cash", "card", "bank_transfer", "other"].map(item => <option key={item} value={item}>{methodLabel(item, language)}</option>)}</select></label>
      </div>
      <div className="form-actions">
        <button className="primary-action" disabled={busy || !book || !amount} onClick={() => void collect()}>{busy ? (ar ? "جارٍ التحصيل..." : "Processing...") : (ar ? "تأكيد التحصيل" : "Confirm collection")}</button>
        <button className="secondary-action" onClick={() => { setAmount(formatMinorInput(detail.remainingMinor, detail.currencyCode)); setPaymentKey(crypto.randomUUID()); }}>{ar ? "المتبقي كاملًا" : "Full remaining"}</button>
      </div>
    </div>}
  </article>;
}
