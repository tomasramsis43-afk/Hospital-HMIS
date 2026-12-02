import { useCallback, useEffect, useState } from "react";
import { api, formatMinor } from "../api/client";
import NewServiceCaseForm from "./NewServiceCaseForm";
import OutstandingReport from "./OutstandingReport";
import ServiceCaseDetail from "./ServiceCaseDetail";
import { errorText, financialLabel, frontDeskRoles, reportRoles } from "./serviceCases";
import type { CaseSummary, Language } from "./serviceCases";

type Tab = "cases" | "new" | "report";

export default function ServiceCasesPage({ token, language, role }: { token: string; language: Language; role: string }) {
  const ar = language === "ar";
  const canCreate = frontDeskRoles.includes(role);
  const canReport = reportRoles.includes(role);
  const [tab, setTab] = useState<Tab>("cases");
  const [query, setQuery] = useState("");
  const [outstandingOnly, setOutstandingOnly] = useState(false);
  const [items, setItems] = useState<CaseSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  const search = useCallback(async () => {
    setError("");
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (outstandingOnly) params.set("outstandingOnly", "1");
    try { setItems((await api<{ items: CaseSummary[] }>(`/api/service-cases?${params}`, {}, token)).items); }
    catch (error) { setError(errorText(error, language)); }
  }, [query, outstandingOnly, token, language]);

  useEffect(() => { void search(); }, [outstandingOnly, token]);

  return <section className="page-content">
    <div className="welcome-row"><div><h1>{ar ? "الخدمات متعددة الجلسات والتقسيط" : "Multi-session services and installments"}</h1><p>{ar ? "مرجع ثابت لكل خدمة، دفعات بإيصال مستقل، وجلسات بحالات منفصلة" : "One fixed reference per service, a receipt per payment, sessions tracked separately"}</p></div></div>
    <div className="tabs no-print" role="tablist">
      <button role="tab" aria-selected={tab === "cases"} className={tab === "cases" ? "tab active" : "tab"} onClick={() => setTab("cases")}>{ar ? "الخدمات" : "Services"}</button>
      {canCreate && <button role="tab" aria-selected={tab === "new"} className={tab === "new" ? "tab active" : "tab"} onClick={() => setTab("new")}>{ar ? "خدمة جديدة" : "New service"}</button>}
      {canReport && <button role="tab" aria-selected={tab === "report"} className={tab === "report" ? "tab active" : "tab"} onClick={() => setTab("report")}>{ar ? "تقرير المديونيات" : "Outstanding balances"}</button>}
    </div>
    {error && <div className="login-error">{error}</div>}

    {tab === "new" && <NewServiceCaseForm token={token} language={language} onCreated={caseId => { setSelected(caseId); setTab("cases"); void search(); }} />}
    {tab === "report" && <OutstandingReport token={token} language={language} />}
    {tab === "cases" && <>
      <div className="patients-toolbar">
        <label className="search-box"><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => event.key === "Enter" && void search()} placeholder={ar ? "الاسم أو الهاتف أو MRN أو رقم المرجع" : "Name, phone, MRN or reference"} /></label>
        <label className="check-row"><input type="checkbox" checked={outstandingOnly} onChange={event => setOutstandingOnly(event.target.checked)} />{ar ? "المتبقي فقط" : "With balance only"}</label>
        <button className="secondary-action" onClick={() => void search()}>{ar ? "بحث" : "Search"}</button>
      </div>
      <div className="patients-table-wrap"><table className="patients-table"><thead><tr>
        <th>{ar ? "المرجع" : "Ref"}</th><th>{ar ? "المريض" : "Patient"}</th><th>{ar ? "الإجراء" : "Procedure"}</th><th>{ar ? "الإجمالي" : "Total"}</th><th>{ar ? "المتبقي" : "Remaining"}</th><th>{ar ? "الحالة" : "Status"}</th><th />
      </tr></thead><tbody>{items.map(item => <tr key={item.caseId} className={selected === item.caseId ? "row-selected" : undefined}>
        <td><b>{item.caseNumber}</b></td><td>{item.patient.name}<br /><small>{item.patient.mrn}</small></td><td>{item.service}</td>
        <td>{formatMinor(item.totalMinor, item.currencyCode, language)}</td><td>{formatMinor(item.remainingMinor, item.currencyCode, language)}</td>
        <td><span className={`state-pill ${item.financialState}`}>{financialLabel(item.financialState, language)}</span></td>
        <td><button className="secondary-action" onClick={() => setSelected(item.caseId)}>{ar ? "فتح" : "Open"}</button></td>
      </tr>)}{!items.length && <tr><td colSpan={7} className="empty-table">{ar ? "لا توجد خدمات مطابقة" : "No matching services"}</td></tr>}</tbody></table></div>
      {selected && <ServiceCaseDetail key={selected} token={token} language={language} role={role} caseId={selected} onChanged={() => void search()} />}
    </>}
  </section>;
}
