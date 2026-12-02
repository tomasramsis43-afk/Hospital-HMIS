import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api, formatMinor } from "../api/client";
import { errorText } from "./serviceCases";
import type { Language } from "./serviceCases";

type Patient = { id: string; mrn: string; fullName: string };
type Named = { id: string; name_ar?: string; name_en?: string; display_name?: string; price_minor?: number; currency_code?: string };
type Created = { caseNumber: number; queueNumber: string; invoice: { id: string; totalMinor: number; currencyCode: string } };

export default function NewServiceCaseForm({ token, language, onCreated }: { token: string; language: Language; onCreated: (caseId: string) => void }) {
  const ar = language === "ar";
  const [query, setQuery] = useState("");
  const [patients, setPatients] = useState<Patient[]>([]);
  const [patient, setPatient] = useState("");
  const [clinics, setClinics] = useState<Named[]>([]);
  const [providers, setProviders] = useState<Named[]>([]);
  const [services, setServices] = useState<Named[]>([]);
  const [clinic, setClinic] = useState("");
  const [provider, setProvider] = useState("");
  const [service, setService] = useState("");
  const [planned, setPlanned] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([api<{ items: Named[] }>("/api/catalog/clinics", {}, token), api<{ items: Named[] }>("/api/catalog/services", {}, token)])
      .then(([c, s]) => { setClinics(c.items); setServices(s.items); })
      .catch(error => setError(errorText(error, language)));
  }, [token, language]);

  useEffect(() => {
    if (!clinic) { setProviders([]); return; }
    void api<{ items: Named[] }>(`/api/catalog/providers?clinicId=${encodeURIComponent(clinic)}`, {}, token)
      .then(result => setProviders(result.items))
      .catch(error => setError(errorText(error, language)));
  }, [clinic, token, language]);

  async function search() {
    setError("");
    try {
      const result = await api<{ items: Patient[] }>(`/api/patients?q=${encodeURIComponent(query)}`, {}, token);
      setPatients(result.items);
    } catch (error) { setError(errorText(error, language)); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const plannedSessions = planned ? Number(planned) : undefined;
      const result = await api<Created & { caseId: string }>("/api/service-cases", {
        method: "POST",
        body: JSON.stringify({ patientId: patient, clinicId: clinic, providerId: provider, serviceId: service, plannedSessions }),
      }, token);
      setCreated(result);
      onCreated(result.caseId);
    } catch (error) { setError(errorText(error, language)); }
    finally { setBusy(false); }
  }

  return <div className="case-form-stack">
    {error && <div className="login-error">{error}</div>}
    {created && <div className="success-message">{ar ? `تم إنشاء الخدمة برقم مرجع ${created.caseNumber}، الدور ${created.queueNumber}. المبلغ ${formatMinor(created.invoice.totalMinor, created.invoice.currencyCode, language)} بانتظار التحصيل.` : `Service reference ${created.caseNumber} created, queue ${created.queueNumber}. ${formatMinor(created.invoice.totalMinor, created.invoice.currencyCode, language)} awaits collection.`}</div>}
    <div className="patient-form">
      <h2>{ar ? "المريض" : "Patient"}</h2>
      <div className="patients-toolbar">
        <label className="search-box"><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => event.key === "Enter" && void search()} placeholder={ar ? "رقم الملف أو الاسم أو الهاتف" : "MRN, name or phone"} /></label>
        <button className="secondary-action" onClick={() => void search()}>{ar ? "بحث" : "Search"}</button>
      </div>
      <div className="patient-pick-list">
        {patients.map(item => <button key={item.id} className={patient === item.id ? "patient-pick selected" : "patient-pick"} onClick={() => setPatient(item.id)}><b>{item.mrn}</b><span>{item.fullName}</span></button>)}
      </div>
    </div>
    <form className="patient-form" onSubmit={submit}>
      <h2>{ar ? "الخدمة متعددة الجلسات" : "Multi-session service"}</h2>
      <div className="patient-form-grid">
        <label>{ar ? "العيادة" : "Clinic"}<select required value={clinic} onChange={event => { setClinic(event.target.value); setProvider(""); }}><option value="">{ar ? "اختر العيادة" : "Select clinic"}</option>{clinics.map(item => <option key={item.id} value={item.id}>{item.name_ar ?? item.name_en}</option>)}</select></label>
        <label>{ar ? "الطبيب" : "Provider"}<select required value={provider} onChange={event => setProvider(event.target.value)}><option value="">{ar ? "اختر الطبيب" : "Select provider"}</option>{providers.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}</select></label>
        <label>{ar ? "الإجراء" : "Procedure"}<select required value={service} onChange={event => setService(event.target.value)}><option value="">{ar ? "اختر الإجراء" : "Select procedure"}</option>{services.map(item => <option key={item.id} value={item.id}>{item.name_ar ?? item.name_en} - {formatMinor(item.price_minor ?? 0, item.currency_code ?? "EGP", language)}</option>)}</select></label>
        <label>{ar ? "عدد الجلسات المخطط" : "Planned sessions"}<input type="number" min="1" max="60" step="1" value={planned} onChange={event => setPlanned(event.target.value)} /></label>
      </div>
      <div className="form-actions"><button className="primary-action" type="submit" disabled={busy || !patient}>{busy ? (ar ? "جارٍ الحفظ..." : "Saving...") : (ar ? "إنشاء الخدمة وإرسالها للخزنة" : "Create service and send to cashier")}</button></div>
    </form>
  </div>;
}
