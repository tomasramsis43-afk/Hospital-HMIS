import { useState } from "react";
import { api, currencyDigits, formatMinor } from "../api/client";
import { errorText, financialLabel, toCsv } from "./serviceCases";
import type { CaseSummary, Language } from "./serviceCases";

type Report = { clinicCode: string; items: CaseSummary[]; totals: { cases: number; totalMinor: number; paidMinor: number; remainingMinor: number } };

export default function OutstandingReport({ token, language }: { token: string; language: Language }) {
  const ar = language === "ar";
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");
  const [outstandingOnly, setOutstandingOnly] = useState(true);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true); setError("");
    const params = new URLSearchParams({ outstandingOnly: outstandingOnly ? "1" : "0" });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (query.trim()) params.set("q", query.trim());
    try { setReport(await api<Report>(`/api/reports/dental-outstanding-balances?${params}`, {}, token)); }
    catch (error) { setError(errorText(error, language)); }
    finally { setBusy(false); }
  }

  function exportCsv() {
    if (!report) return;
    const header = ["Patient", "Phone", "MRN", "Reference", "Procedure", "Provider", "Total", "Paid", "Remaining", "Planned sessions", "Completed sessions", "Remaining sessions", "First session", "Last session", "Last payment", "Status"];
    const major = (value: number, code: string) => String(value / 10 ** currencyDigits(code));
    const rows = report.items.map(item => [item.patient.name, item.patient.phone ?? "", item.patient.mrn, String(item.caseNumber), item.service, item.provider,
      major(item.totalMinor, item.currencyCode), major(item.paidMinor, item.currencyCode), major(item.remainingMinor, item.currencyCode), String(item.plannedSessions ?? ""), String(item.completedSessions), String(item.remainingSessions ?? ""),
      item.firstSessionAt ?? "", item.lastSessionAt ?? "", item.lastPaymentAt ?? "", item.financialState]);
    const url = URL.createObjectURL(new Blob([toCsv([header, ...rows])], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `dental-outstanding-${new Date().toISOString().slice(0, 10)}.csv`; link.click();
    URL.revokeObjectURL(url);
  }

  const currency = report?.items[0]?.currencyCode ?? "EGP";
  const money = (value: number) => formatMinor(value, currency, language);
  const date = (value: string | null) => value ? new Date(value).toLocaleDateString(ar ? "ar" : "en") : "-";

  return <div className="case-form-stack">
    <div className="patient-form no-print">
      <h2>{ar ? "تقرير مديونيات الأسنان" : "Dental outstanding balances"}</h2>
      <div className="patient-form-grid">
        <label>{ar ? "من تاريخ" : "From"}<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>{ar ? "إلى تاريخ" : "To"}<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        <label>{ar ? "اسم المريض أو الهاتف أو MRN أو المرجع" : "Name, phone, MRN or reference"}<input value={query} onChange={event => setQuery(event.target.value)} /></label>
      </div>
      <label className="check-row"><input type="checkbox" checked={outstandingOnly} onChange={event => setOutstandingOnly(event.target.checked)} />{ar ? "المديونيات فقط" : "Outstanding only"}</label>
      <div className="form-actions">
        <button className="primary-action" disabled={busy} onClick={() => void load()}>{ar ? "عرض التقرير" : "Run report"}</button>
        {report && <><button className="secondary-action" onClick={() => window.print()}>{ar ? "طباعة" : "Print"}</button><button className="secondary-action" onClick={exportCsv}>{ar ? "تصدير CSV" : "Export CSV"}</button></>}
      </div>
    </div>
    {error && <div className="login-error">{error}</div>}
    {report && <>
      <div className="case-figures">
        <div><small>{ar ? "عدد الخدمات" : "Services"}</small><b>{report.totals.cases}</b></div>
        <div><small>{ar ? "إجمالي القيمة" : "Total value"}</small><b>{money(report.totals.totalMinor)}</b></div>
        <div className="remaining"><small>{ar ? "إجمالي المتبقي" : "Total remaining"}</small><b>{money(report.totals.remainingMinor)}</b></div>
      </div>
      <div className="patients-table-wrap"><table className="patients-table"><thead><tr>
        <th>{ar ? "المريض" : "Patient"}</th><th>{ar ? "الهاتف" : "Phone"}</th><th>MRN</th><th>{ar ? "المرجع" : "Ref"}</th><th>{ar ? "الإجراء" : "Procedure"}</th><th>{ar ? "الطبيب" : "Provider"}</th>
        <th>{ar ? "الإجمالي" : "Total"}</th><th>{ar ? "المدفوع" : "Paid"}</th><th>{ar ? "المتبقي" : "Remaining"}</th><th>{ar ? "الجلسات" : "Sessions"}</th><th>{ar ? "أول جلسة" : "First"}</th><th>{ar ? "آخر جلسة" : "Last"}</th><th>{ar ? "آخر تحصيل" : "Last payment"}</th><th>{ar ? "الحالة" : "Status"}</th>
      </tr></thead><tbody>{report.items.map(item => <tr key={item.caseId}>
        <td>{item.patient.name}</td><td>{item.patient.phone ?? "-"}</td><td>{item.patient.mrn}</td><td>{item.caseNumber}</td><td>{item.service}</td><td>{item.provider}</td>
        <td>{money(item.totalMinor)}</td><td>{money(item.paidMinor)}</td><td>{money(item.remainingMinor)}</td>
        <td>{item.completedSessions}{item.plannedSessions !== null ? ` / ${item.plannedSessions}` : ""}</td>
        <td>{date(item.firstSessionAt)}</td><td>{date(item.lastSessionAt)}</td><td>{date(item.lastPaymentAt)}</td><td>{financialLabel(item.financialState, language)}</td>
      </tr>)}{!report.items.length && <tr><td colSpan={14} className="empty-table">{ar ? "لا توجد نتائج" : "No results"}</td></tr>}</tbody></table></div>
    </>}
  </div>;
}
