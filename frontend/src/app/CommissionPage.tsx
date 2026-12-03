import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api, formatMinor, parseMajorToMinor } from "../api/client";
import { errorText } from "./serviceCases";
import type { Language } from "./serviceCases";

type Named = { id: string; name_ar?: string; name_en?: string; display_name?: string };
type Rule = { id: string; kind: "percent" | "fixed"; percent_bps: number | null; fixed_minor: number | null; effective_from: string; effective_to: string | null; provider_name: string | null; service_name: string | null; clinic_name: string | null };
type Entitlement = { providerId: string; providerName: string; invoices: number; basisMinor: number; doctorMinor: number; hospitalMinor: number };
type Scope = "default" | "clinic" | "provider" | "service" | "providerService";

const currency = "EGP";
const manageRoles = ["system_admin", "finance"];
const ruleErrors: Record<string, [string, string]> = {
  commission_rule_overlaps_existing: ["توجد قاعدة أخرى لنفس النطاق في نفس الفترة. أنهِ القديمة أولًا", "Another rule covers the same scope in that period. End the old one first"],
  invalid_commission_rule: ["بيانات القاعدة غير صحيحة", "The rule details are invalid"],
  commission_rule_already_ended: ["القاعدة منتهية بالفعل", "The rule has already ended"],
  invalid_end_date: ["تاريخ الانتهاء غير صحيح", "The end date is invalid"],
};
const today = () => new Date().toISOString().slice(0, 10);

export default function CommissionPage({ token, language, role }: { token: string; language: Language; role: string }) {
  const ar = language === "ar";
  const canManage = manageRoles.includes(role);
  const [tab, setTab] = useState<"rules" | "report">("rules");
  const [error, setError] = useState("");
  const fail = (e: unknown) => {
    const code = e instanceof Error ? e.message : "";
    setError(ruleErrors[code] ? ruleErrors[code][ar ? 0 : 1] : errorText(e, language));
  };

  return <section className="page-content">
    <div className="welcome-row"><div><h1>{ar ? "عمولات الأطباء" : "Doctor commissions"}</h1></div></div>
    <div className="tabs no-print" role="tablist">
      <button role="tab" aria-selected={tab === "rules"} className={tab === "rules" ? "tab active" : "tab"} onClick={() => setTab("rules")}>{ar ? "القواعد" : "Rules"}</button>
      <button role="tab" aria-selected={tab === "report"} className={tab === "report" ? "tab active" : "tab"} onClick={() => setTab("report")}>{ar ? "مستحقات الأطباء" : "Doctor entitlements"}</button>
    </div>
    {error && <div className="login-error">{error}</div>}
    {tab === "rules" ? <Rules token={token} language={language} canManage={canManage} fail={fail} clear={() => setError("")} /> : <Report token={token} language={language} fail={fail} clear={() => setError("")} />}
  </section>;
}

type PanelProps = { token: string; language: Language; fail: (e: unknown) => void; clear: () => void };

function Rules({ token, language, canManage, fail, clear }: PanelProps & { canManage: boolean }) {
  const ar = language === "ar";
  const [rules, setRules] = useState<Rule[]>([]);
  const [clinics, setClinics] = useState<Named[]>([]);
  const [services, setServices] = useState<Named[]>([]);
  const [providers, setProviders] = useState<Named[]>([]);
  const [scope, setScope] = useState<Scope>("default");
  const [clinic, setClinic] = useState("");
  const [provider, setProvider] = useState("");
  const [service, setService] = useState("");
  const [kind, setKind] = useState<"percent" | "fixed">("percent");
  const [value, setValue] = useState("");
  const [from, setFrom] = useState(today());
  const [busy, setBusy] = useState(false);
  const name = (item: Named) => (ar ? item.name_ar : item.name_en) ?? item.display_name ?? item.id;

  const load = useCallback(async () => {
    try { setRules((await api<{ items: Rule[] }>("/api/commission/rules", {}, token)).items); } catch (e) { fail(e); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!canManage) return;
    void Promise.all([api<{ items: Named[] }>("/api/catalog/clinics", {}, token), api<{ items: Named[] }>("/api/catalog/services", {}, token)])
      .then(([c, s]) => { setClinics(c.items); setServices(s.items); }).catch(fail);
  }, [token, canManage]);
  useEffect(() => {
    if (!clinic) { setProviders([]); return; }
    void api<{ items: Named[] }>(`/api/catalog/providers?clinicId=${encodeURIComponent(clinic)}`, {}, token).then(r => setProviders(r.items)).catch(fail);
  }, [clinic, token]);

  const needsClinic = scope === "clinic" || scope === "provider" || scope === "providerService";
  const needsProvider = scope === "provider" || scope === "providerService";
  const needsService = scope === "service" || scope === "providerService";

  async function create(event: FormEvent) {
    event.preventDefault(); clear();
    let amount: number | null;
    if (kind === "percent") {
      const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
      amount = match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0") : null;
    } else amount = parseMajorToMinor(value, currency);
    if (amount === null) { fail(new Error("invalid_commission_rule")); return; }
    const body: Record<string, unknown> = { kind, effectiveFrom: from, [kind === "percent" ? "percentBps" : "fixedMinor"]: amount };
    if (scope === "clinic") body.clinicId = clinic;
    if (needsProvider) body.providerId = provider;
    if (needsService) body.serviceId = service;
    setBusy(true);
    try { await api("/api/commission/rules", { method: "POST", body: JSON.stringify(body) }, token); setValue(""); await load(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function end(rule: Rule) {
    const date = window.prompt(ar ? "آخر يوم تسري فيه القاعدة (YYYY-MM-DD)" : "Last day the rule applies (YYYY-MM-DD)", today());
    if (!date) return;
    clear();
    try { await api(`/api/commission/rules/${rule.id}/end`, { method: "POST", body: JSON.stringify({ effectiveTo: date }) }, token); await load(); }
    catch (e) { fail(e); }
  }

  const scopeText = (rule: Rule) => {
    const parts = [rule.clinic_name, rule.provider_name, rule.service_name].filter(Boolean);
    return parts.length ? parts.join(" / ") : (ar ? "افتراضية لكل الخدمات" : "Default for everything");
  };
  const valueText = (rule: Rule) => rule.kind === "percent" ? `${(Number(rule.percent_bps) / 100).toFixed(2)}%` : formatMinor(Number(rule.fixed_minor), currency, language);
  const scopes: [Scope, string, string][] = [["default", "افتراضية", "Default"], ["clinic", "عيادة", "Clinic"], ["provider", "طبيب", "Doctor"], ["service", "خدمة", "Service"], ["providerService", "طبيب وخدمة", "Doctor and service"]];

  return <>
    {canManage && <form className="case-form-stack" onSubmit={create}>
      <div className="patient-form-grid">
        <label>{ar ? "تسري على" : "Applies to"}<select value={scope} onChange={e => { setScope(e.target.value as Scope); setClinic(""); setProvider(""); setService(""); }}>{scopes.map(([key, a, e]) => <option key={key} value={key}>{ar ? a : e}</option>)}</select></label>
        {needsClinic && <label>{ar ? "العيادة" : "Clinic"}<select value={clinic} onChange={e => { setClinic(e.target.value); setProvider(""); }} required><option value="" />{clinics.map(c => <option key={c.id} value={c.id}>{name(c)}</option>)}</select></label>}
        {needsProvider && <label>{ar ? "الطبيب" : "Doctor"}<select value={provider} onChange={e => setProvider(e.target.value)} required><option value="" />{providers.map(p => <option key={p.id} value={p.id}>{name(p)}</option>)}</select></label>}
        {needsService && <label>{ar ? "الخدمة" : "Service"}<select value={service} onChange={e => setService(e.target.value)} required><option value="" />{services.map(s => <option key={s.id} value={s.id}>{name(s)}</option>)}</select></label>}
        <label>{ar ? "نوع النصيب" : "Share type"}<select value={kind} onChange={e => { setKind(e.target.value as "percent" | "fixed"); setValue(""); }}><option value="percent">{ar ? "نسبة مئوية" : "Percentage"}</option><option value="fixed">{ar ? "مبلغ ثابت" : "Fixed amount"}</option></select></label>
        <label>{kind === "percent" ? (ar ? "النسبة %" : "Percent") : (ar ? "المبلغ (جنيه)" : "Amount (EGP)")}<input inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} required /></label>
        <label>{ar ? "تبدأ من" : "Starts on"}<input type="date" value={from} onChange={e => setFrom(e.target.value)} required /></label>
      </div>
      <div><button type="submit" disabled={busy}>{ar ? "إضافة القاعدة" : "Add rule"}</button></div>
    </form>}
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr>
      <th>{ar ? "النطاق" : "Scope"}</th><th>{ar ? "النصيب" : "Share"}</th><th>{ar ? "من" : "From"}</th><th>{ar ? "إلى" : "To"}</th>{canManage && <th />}
    </tr></thead><tbody>{rules.map(rule => <tr key={rule.id}>
      <td>{scopeText(rule)}</td><td>{valueText(rule)}</td><td>{rule.effective_from}</td><td>{rule.effective_to ?? (ar ? "مفتوحة" : "Open")}</td>
      {canManage && <td>{!rule.effective_to && <button className="secondary-action" onClick={() => void end(rule)}>{ar ? "إنهاء" : "End"}</button>}</td>}
    </tr>)}{!rules.length && <tr><td colSpan={5} className="empty-table">{ar ? "لا توجد قواعد. كل الإيراد يُحسب للمستشفى" : "No rules. All revenue goes to the hospital"}</td></tr>}</tbody></table></div>
  </>;
}

function Report({ token, language, fail, clear }: PanelProps) {
  const ar = language === "ar";
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const [items, setItems] = useState<Entitlement[]>([]);

  const load = useCallback(async () => {
    clear();
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    try { setItems((await api<{ items: Entitlement[] }>(`/api/reports/doctor-entitlements?${params}`, {}, token)).items); } catch (e) { fail(e); }
  }, [from, to, token]);

  useEffect(() => { void load(); }, []);
  const sum = (pick: (item: Entitlement) => number) => items.reduce((total, item) => total + pick(item), 0);
  const money = (minor: number) => formatMinor(minor, currency, language);

  return <>
    <div className="patients-toolbar no-print">
      <label>{ar ? "من" : "From"}<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>{ar ? "إلى" : "To"}<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <button className="secondary-action" onClick={() => void load()}>{ar ? "عرض" : "Show"}</button>
      <button className="secondary-action" onClick={() => window.print()}>{ar ? "طباعة" : "Print"}</button>
    </div>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr>
      <th>{ar ? "الطبيب" : "Doctor"}</th><th>{ar ? "الفواتير" : "Invoices"}</th><th>{ar ? "الإيراد" : "Revenue"}</th><th>{ar ? "نصيب الطبيب" : "Doctor share"}</th><th>{ar ? "نصيب المستشفى" : "Hospital share"}</th>
    </tr></thead><tbody>{items.map(item => <tr key={item.providerId}>
      <td>{item.providerName}</td><td>{item.invoices}</td><td>{money(item.basisMinor)}</td><td>{money(item.doctorMinor)}</td><td>{money(item.hospitalMinor)}</td>
    </tr>)}{items.length > 0 && <tr><td><b>{ar ? "الإجمالي" : "Total"}</b></td><td><b>{sum(i => i.invoices)}</b></td><td><b>{money(sum(i => i.basisMinor))}</b></td><td><b>{money(sum(i => i.doctorMinor))}</b></td><td><b>{money(sum(i => i.hospitalMinor))}</b></td></tr>}
    {!items.length && <tr><td colSpan={5} className="empty-table">{ar ? "لا توجد فواتير مدفوعة في الفترة" : "No paid invoices in this period"}</td></tr>}</tbody></table></div>
  </>;
}
