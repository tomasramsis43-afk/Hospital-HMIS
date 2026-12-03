import { useEffect, useMemo, useState } from "react";
import { BookOpen, Lock, Plus, RefreshCw, Scale, ShieldCheck } from "lucide-react";
import { api, formatMinor, formatMinorInput, parseMajorToMinor } from "../api/client";

type Account = { id: string; code: string; name_ar: string; name_en: string; type: string; is_postable: number };
type TrialRow = { accountId: string; code: string; nameAr: string; nameEn: string; type: string; debitMinor: number; creditMinor: number; balanceMinor: number };
type Trial = { from: string; to: string; items: TrialRow[]; totals: { debitMinor: number; creditMinor: number } };
type StatementLine = { accountId: string; code: string; nameAr: string; nameEn: string; amountMinor: number };
type Income = { from: string; to: string; revenue: StatementLine[]; expenses: StatementLine[]; totals: { revenueMinor: number; expenseMinor: number; profitMinor: number } };
type JournalEntry = { id: string; entry_number: number; entry_date: string; description: string; source_type: string | null; status: string; total_debit_minor: number; line_count: number };
type JournalLine = { id: string; line_number: number; account_code: string; name_ar: string; name_en: string; debit_minor: number; credit_minor: number; memo: string | null };
type Period = { id: string; start_date: string; end_date: string; status: string; closed_at: string | null };
type ShiftRow = {
  id: string; cashier_name: string; currency_code: string; opening_float_minor: number; status: string;
  opened_at: string; closed_at: string | null; counted_cash_minor: number | null; expected_cash_minor: number | null;
  variance_minor: number | null; approved_by: string | null; approved_at: string | null; note: string | null;
};

const today = new Date().toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;
type Tab = "trial" | "income" | "journal" | "periods" | "shifts";

export default function FinancePage({ token, language, role }: { token: string; language: "ar" | "en"; role: string }) {
  const ar = language === "ar";
  const canManage = role === "system_admin" || role === "finance";
  const [tab, setTab] = useState<Tab>("trial");
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [income, setIncome] = useState<Income | null>(null);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selected, setSelected] = useState<{ entry: JournalEntry; lines: JournalLine[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ entryDate: today, description: "", debitAccountId: "", creditAccountId: "", amount: "" });

  const currency = "EGP";
  const postable = useMemo(() => accounts.filter(account => Number(account.is_postable) === 1), [accounts]);

  async function load() {
    setBusy(true);
    setError("");
    try {
      const query = `?from=${from}&to=${to}`;
      const [t, i, j, p, a] = await Promise.all([
        api<Trial>(`/api/reports/trial-balance${query}`, {}, token),
        api<Income>(`/api/reports/income-statement${query}`, {}, token),
        api<{ items: JournalEntry[] }>("/api/accounting/journal?limit=100", {}, token),
        api<{ items: Period[] }>("/api/accounting/periods", {}, token),
        api<{ items: Account[] }>("/api/accounting/accounts", {}, token),
      ]);
      setTrial(t); setIncome(i); setJournal(j.items); setPeriods(p.items); setAccounts(a.items);
      if (canManage) {
        const s = await api<{ items: ShiftRow[] }>(`/api/cashier/shifts?from=${from}&to=${to}`, {}, token);
        setShifts(s.items);
      }
    } catch {
      setError(ar ? "تعذر تحميل البيانات المحاسبية. تحقق من الصلاحيات واتصال الخادم." : "Could not load accounting data. Check permissions and server connectivity.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, [token]);

  async function openEntry(entry: JournalEntry) {
    try {
      const detail = await api<{ entry: JournalEntry; lines: JournalLine[] }>(`/api/accounting/journal/${entry.id}`, {}, token);
      setSelected(detail);
    } catch {
      setError(ar ? "تعذر تحميل تفاصيل القيد." : "Could not load journal entry details.");
    }
  }

  async function closePeriod(period: Period) {
    if (!window.confirm(ar ? `إغلاق الفترة ${period.start_date} — ${period.end_date}؟ لا يمكن التراجع.` : `Close period ${period.start_date} — ${period.end_date}? This cannot be undone.`)) return;
    setBusy(true); setError("");
    try {
      await api(`/api/accounting/periods/${period.id}/close`, { method: "POST", body: JSON.stringify({}) }, token);
      await load();
    } catch {
      setError(ar ? "تعذر إغلاق الفترة." : "Could not close the period.");
    } finally { setBusy(false); }
  }

  async function approveShift(shift: ShiftRow) {
    if (!window.confirm(ar ? `اعتماد إغلاق وردية ${shift.cashier_name}؟` : `Approve ${shift.cashier_name}'s closed shift?`)) return;
    setBusy(true); setError("");
    try {
      await api(`/api/cashier/shifts/${shift.id}/approve`, { method: "POST", body: JSON.stringify({}) }, token);
      await load();
    } catch {
      setError(ar ? "تعذر اعتماد الوردية. يجب أن تكون مغلقة وبمُعتمد مختلف عن أمين الخزنة." : "Could not approve the shift. It must be closed and approved by someone other than the cashier.");
    } finally { setBusy(false); }
  }

  async function postManual() {
    const amountMinor = parseMajorToMinor(form.amount, currency);
    if (!form.description.trim() || !form.debitAccountId || !form.creditAccountId || form.debitAccountId === form.creditAccountId || amountMinor === null || amountMinor <= 0) {
      setError(ar ? "أدخل تاريخاً ووصفاً وحسابين مختلفين ومبلغاً صحيحاً." : "Enter a date, description, two different accounts and a valid amount.");
      return;
    }
    setBusy(true); setError("");
    try {
      await api("/api/accounting/journal", {
        method: "POST",
        body: JSON.stringify({
          entryDate: form.entryDate,
          description: form.description.trim(),
          currencyCode: currency,
          lines: [{ accountId: form.debitAccountId, debitMinor: amountMinor }, { accountId: form.creditAccountId, creditMinor: amountMinor }],
        }),
      }, token);
      setForm({ entryDate: today, description: "", debitAccountId: "", creditAccountId: "", amount: "" });
      await load();
    } catch {
      setError(ar ? "رفض الخادم القيد. تأكد من أن الفترة مفتوحة والحسابات قابلة للترحيل." : "The server rejected the entry. Verify the period is open and both accounts are postable.");
    } finally { setBusy(false); }
  }

  const tabs: { key: Tab; ar: string; en: string }[] = [
    { key: "trial", ar: "ميزان المراجعة", en: "Trial balance" },
    { key: "income", ar: "قائمة الدخل", en: "Income statement" },
    { key: "journal", ar: "دفتر اليومية", en: "Journal" },
    { key: "periods", ar: "الفترات المحاسبية", en: "Periods" },
    { key: "shifts", ar: "اعتماد الورديات", en: "Shift approval" },
  ];

  return <section className="page-content">
    <div className="welcome-row">
      <div><div className="eyebrow">{ar ? "المحاسبة والمالية" : "ACCOUNTING & FINANCE"}</div><h1>{ar ? "دفتر اليومية المزدوج" : "Double-entry ledger"}</h1><p>{ar ? "أرصدة وميزان مراجعة من القيود المرحّلة فقط" : "Balances and trial balance from posted entries only"}</p></div>
      <button className="secondary-action" onClick={() => void load()} disabled={busy}><RefreshCw size={15}/>{ar ? "تحديث" : "Refresh"}</button>
    </div>
    {error && <div className="login-error">{error}</div>}
    <div className="tabs">{tabs.map(item => <button key={item.key} className={tab === item.key ? "tab active" : "tab"} onClick={() => setTab(item.key)}>{ar ? item.ar : item.en}</button>)}</div>
    {(tab === "trial" || tab === "income") && <div className="patients-toolbar">
      <label className="check-row">{ar ? "من" : "From"}<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label className="check-row">{ar ? "إلى" : "To"}<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
      <button className="secondary-action" onClick={() => void load()} disabled={busy}>{ar ? "تطبيق" : "Apply"}</button>
    </div>}

    {tab === "trial" && <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar ? "الحساب" : "Account"}</th><th>{ar ? "النوع" : "Type"}</th><th>{ar ? "مدين" : "Debit"}</th><th>{ar ? "دائن" : "Credit"}</th><th>{ar ? "الرصيد" : "Balance"}</th></tr></thead><tbody>
      {trial?.items.map(row => <tr key={row.accountId}><td><b>{row.code}</b> {ar ? row.nameAr : row.nameEn}</td><td>{row.type}</td><td>{formatMinor(row.debitMinor, currency, language)}</td><td>{formatMinor(row.creditMinor, currency, language)}</td><td>{formatMinor(row.balanceMinor, currency, language)}</td></tr>)}
      {trial && <tr><td colSpan={2}><b>{ar ? "الإجمالي" : "Total"}</b></td><td><b>{formatMinor(trial.totals.debitMinor, currency, language)}</b></td><td><b>{formatMinor(trial.totals.creditMinor, currency, language)}</b></td><td><Scale size={15}/></td></tr>}
      {!trial?.items.length && <tr><td colSpan={5} className="empty-table">{ar ? "لا توجد قيود مرحّلة في هذه الفترة" : "No posted entries in this period"}</td></tr>}
    </tbody></table></div>}

    {tab === "income" && income && <div className="bottom-grid">
      <article className="panel"><div className="panel-title"><h2>{ar ? "الإيرادات" : "Revenue"}</h2><span className="muted-tag">{formatMinor(income.totals.revenueMinor, currency, language)}</span></div>
        <div className="patients-table-wrap" style={{ marginTop: 10 }}><table className="patients-table"><tbody>{income.revenue.map(row => <tr key={row.accountId}><td><b>{row.code}</b> {ar ? row.nameAr : row.nameEn}</td><td>{formatMinor(row.amountMinor, currency, language)}</td></tr>)}{!income.revenue.length && <tr><td className="empty-table">{ar ? "لا توجد إيرادات" : "No revenue"}</td></tr>}</tbody></table></div>
      </article>
      <article className="panel"><div className="panel-title"><h2>{ar ? "المصروفات" : "Expenses"}</h2><span className="muted-tag">{formatMinor(income.totals.expenseMinor, currency, language)}</span></div>
        <div className="patients-table-wrap" style={{ marginTop: 10 }}><table className="patients-table"><tbody>{income.expenses.map(row => <tr key={row.accountId}><td><b>{row.code}</b> {ar ? row.nameAr : row.nameEn}</td><td>{formatMinor(row.amountMinor, currency, language)}</td></tr>)}{!income.expenses.length && <tr><td className="empty-table">{ar ? "لا توجد مصروفات" : "No expenses"}</td></tr>}</tbody></table></div>
        <div className="case-figures" style={{ marginTop: 12 }}><div className={income.totals.profitMinor >= 0 ? "remaining" : ""}><small>{ar ? "صافي الربح" : "Net profit"}</small><b>{formatMinor(income.totals.profitMinor, currency, language)}</b></div></div>
      </article>
    </div>}

    {tab === "journal" && <>
      {canManage && <div className="patient-form"><h2><Plus size={15}/> {ar ? "قيد يدوي" : "Manual journal entry"}</h2>
        <div className="patient-form-grid">
          <label>{ar ? "التاريخ" : "Date"}<input type="date" value={form.entryDate} onChange={event => setForm({ ...form, entryDate: event.target.value })} /></label>
          <label>{ar ? "المبلغ" : "Amount"}<input inputMode="decimal" value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })} placeholder={formatMinorInput(10000, currency)} /></label>
          <label>{ar ? "الوصف" : "Description"}<input value={form.description} maxLength={500} onChange={event => setForm({ ...form, description: event.target.value })} /></label>
          <label>{ar ? "الحساب المدين" : "Debit account"}<select value={form.debitAccountId} onChange={event => setForm({ ...form, debitAccountId: event.target.value })}><option value="">—</option>{postable.map(account => <option key={account.id} value={account.id}>{account.code} · {ar ? account.name_ar : account.name_en}</option>)}</select></label>
          <label>{ar ? "الحساب الدائن" : "Credit account"}<select value={form.creditAccountId} onChange={event => setForm({ ...form, creditAccountId: event.target.value })}><option value="">—</option>{postable.map(account => <option key={account.id} value={account.id}>{account.code} · {ar ? account.name_ar : account.name_en}</option>)}</select></label>
        </div>
        <div className="form-actions"><button className="primary-action" disabled={busy} onClick={() => void postManual()}>{ar ? "ترحيل القيد" : "Post entry"}</button></div>
      </div>}
      <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>#</th><th>{ar ? "التاريخ" : "Date"}</th><th>{ar ? "الوصف" : "Description"}</th><th>{ar ? "المصدر" : "Source"}</th><th>{ar ? "المبلغ" : "Amount"}</th><th>{ar ? "الحالة" : "Status"}</th><th/></tr></thead><tbody>
        {journal.map(entry => <tr key={entry.id}><td><b>{entry.entry_number}</b></td><td>{entry.entry_date}</td><td>{entry.description}</td><td>{entry.source_type ?? "—"}</td><td>{formatMinor(Number(entry.total_debit_minor), currency, language)}</td><td><span className={`state-pill ${entry.status === "posted" ? "paid" : entry.status === "reversed" ? "unpaid" : "partially_paid"}`}>{entry.status}</span></td><td><button className="secondary-action" onClick={() => void openEntry(entry)}><BookOpen size={14}/></button></td></tr>)}
        {!journal.length && <tr><td colSpan={7} className="empty-table">{ar ? "لا توجد قيود" : "No journal entries"}</td></tr>}
      </tbody></table></div>
      {selected && <div className="patient-form case-detail"><div className="case-head"><div><h2>{ar ? `القيد رقم ${selected.entry.entry_number}` : `Entry ${selected.entry.entry_number}`}</h2><p>{selected.entry.description}</p></div><button className="secondary-action" onClick={() => setSelected(null)}>{ar ? "إغلاق" : "Close"}</button></div>
        <table className="patients-table"><thead><tr><th>{ar ? "الحساب" : "Account"}</th><th>{ar ? "مدين" : "Debit"}</th><th>{ar ? "دائن" : "Credit"}</th><th>{ar ? "ملاحظة" : "Memo"}</th></tr></thead><tbody>{selected.lines.map(line => <tr key={line.id}><td><b>{line.account_code}</b> {ar ? line.name_ar : line.name_en}</td><td>{formatMinor(Number(line.debit_minor), currency, language)}</td><td>{formatMinor(Number(line.credit_minor), currency, language)}</td><td>{line.memo ?? "—"}</td></tr>)}</tbody></table>
      </div>}
    </>}

    {tab === "periods" && <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar ? "الفترة" : "Period"}</th><th>{ar ? "الحالة" : "Status"}</th><th>{ar ? "أُغلقت في" : "Closed at"}</th><th>{ar ? "إجراء" : "Action"}</th></tr></thead><tbody>
      {periods.map(period => <tr key={period.id}><td>{period.start_date} — {period.end_date}</td><td><span className={`state-pill ${period.status === "open" ? "paid" : "unpaid"}`}>{period.status}</span></td><td>{period.closed_at ?? "—"}</td><td>{canManage && period.status === "open" ? <button className="secondary-action" disabled={busy} onClick={() => void closePeriod(period)}><Lock size={14}/>{ar ? "إغلاق" : "Close"}</button> : "—"}</td></tr>)}
      {!periods.length && <tr><td colSpan={4} className="empty-table">{ar ? "لا توجد فترات" : "No periods"}</td></tr>}
    </tbody></table></div>}

    {tab === "shifts" && <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar ? "أمين الخزنة" : "Cashier"}</th><th>{ar ? "فُتحت" : "Opened"}</th><th>{ar ? "الافتتاحي" : "Float"}</th><th>{ar ? "المتوقع" : "Expected"}</th><th>{ar ? "المعدود" : "Counted"}</th><th>{ar ? "الفرق" : "Variance"}</th><th>{ar ? "الحالة" : "Status"}</th><th>{ar ? "إجراء" : "Action"}</th></tr></thead><tbody>
      {shifts.map(shift => <tr key={shift.id}><td><b>{shift.cashier_name}</b></td><td>{new Date(shift.opened_at).toLocaleString(ar ? "ar-EG" : "en-GB")}</td><td>{formatMinor(Number(shift.opening_float_minor), shift.currency_code, language)}</td><td>{shift.expected_cash_minor === null ? "—" : formatMinor(Number(shift.expected_cash_minor), shift.currency_code, language)}</td><td>{shift.counted_cash_minor === null ? "—" : formatMinor(Number(shift.counted_cash_minor), shift.currency_code, language)}</td><td>{shift.variance_minor === null ? "—" : (Number(shift.variance_minor) === 0 ? "0.00" : formatMinor(Number(shift.variance_minor), shift.currency_code, language))}</td><td><span className={`state-pill ${shift.approved_by ? "paid" : shift.status === "closed" ? "partially_paid" : "unpaid"}`}>{shift.approved_by ? (ar ? "معتمدة" : "approved") : (shift.status === "open" ? (ar ? "مفتوحة" : "open") : (ar ? "مغلقة" : "closed"))}</span></td><td>{canManage && shift.status === "closed" && !shift.approved_by ? <button className="secondary-action" disabled={busy} onClick={() => void approveShift(shift)}><ShieldCheck size={14}/>{ar ? "اعتماد" : "Approve"}</button> : "—"}</td></tr>)}
      {!shifts.length && <tr><td colSpan={8} className="empty-table">{ar ? "لا توجد ورديات في هذه الفترة" : "No shifts in this period"}</td></tr>}
    </tbody></table></div>}
  </section>;
}
