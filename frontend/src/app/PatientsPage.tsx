import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, Plus, RefreshCw, Search, UserRound } from "lucide-react";
import { api } from "../api/client";

type Patient = { id: string; mrn: string; fullName: string; dateOfBirth: string | null; sex: string; phone: string | null; address?: string | null; status: string; createdAt: string };
type Duplicate = { id: string; mrn: string; fullName: string; dateOfBirth: string | null; sex: string; phone: string | null; matchReason: string };

const emptyForm = { fullName: "", dateOfBirth: "", sex: "unknown", phone: "", nationalId: "", address: "", emergencyContactName: "", emergencyContactPhone: "" };
const reasonLabels: Record<string, { ar: string; en: string }> = {
  national_id: { ar: "نفس الرقم القومي", en: "Same national ID" },
  phone: { ar: "نفس رقم الهاتف", en: "Same phone" },
  name_and_dob: { ar: "نفس الاسم وتاريخ الميلاد", en: "Same name and date of birth" },
};

export default function PatientsPage({ token, language }: { token: string; language: "ar" | "en" }) {
  const ar = language === "ar";
  const [items, setItems] = useState<Patient[]>([]);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [showForm, setShowForm] = useState(false);
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load(search = query) {
    setLoading(true); setError("");
    try {
      const data = await api<{ items: Patient[] }>("/api/patients?q=" + encodeURIComponent(search), {}, token);
      setItems(data.items);
    } catch {
      setError(ar ? "تعذر تحميل ملفات المرضى" : "Could not load patient records");
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(""); }, [token]);

  function update<K extends keyof typeof form>(key: K, value: string) {
    setForm(previous => ({ ...previous, [key]: value }));
  }

  async function submitPatient(confirmDuplicate = false) {
    setError(""); setNotice("");
    try {
      const patient = await api<Patient>("/api/patients", {
        method: "POST",
        body: JSON.stringify({
          fullName: form.fullName,
          dateOfBirth: form.dateOfBirth || undefined,
          sex: form.sex,
          phone: form.phone || undefined,
          nationalId: form.nationalId || undefined,
          address: form.address || undefined,
          emergencyContactName: form.emergencyContactName || undefined,
          emergencyContactPhone: form.emergencyContactPhone || undefined,
          confirmDuplicate,
        }),
      }, token);
      setNotice((ar ? "تم إنشاء ملف المريض: " : "Patient record created: ") + patient.mrn);
      setForm(emptyForm); setDuplicates([]); setShowForm(false);
      await load("");
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      if (message === "possible_duplicate_patient") {
        try {
          const found = await api<{ items: Duplicate[] }>("/api/patients/duplicates", {
            method: "POST",
            body: JSON.stringify({ fullName: form.fullName, dateOfBirth: form.dateOfBirth || undefined, phone: form.phone || undefined, nationalId: form.nationalId || undefined }),
          }, token);
          setDuplicates(found.items);
          setError(ar ? "تم العثور على ملفات مشابهة. راجعها قبل الحفظ." : "Similar records were found. Review them before saving.");
        } catch {
          setError(ar ? "تم رفض التسجيل بسبب تشابه محتمل." : "Registration was rejected because of a possible duplicate.");
        }
        return;
      }
      setError(ar ? "تعذر إنشاء ملف المريض. تحقق من البيانات والصلاحيات." : "Could not create patient. Check the data and your permissions.");
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    await submitPatient(false);
  }

  return <section className="page-content">
    <div className="welcome-row"><div><div className="eyebrow">{ar ? "إدارة السجلات" : "RECORDS MANAGEMENT"}</div><h1>{ar ? "ملفات المرضى" : "Patient records"}</h1><p>{ar ? "تسجيل المرضى وكشف التكرار قبل الحفظ" : "Register patients with duplicate detection before saving"}</p></div><button className="primary-action" onClick={() => { setShowForm(value => !value); setDuplicates([]); setError(""); }}><Plus size={16}/>{ar ? "تسجيل مريض" : "Register patient"}</button></div>
    {notice && <div className="success-message">{notice}</div>}{error && <div className="login-error">{error}</div>}
    {showForm && <form className="patient-form" onSubmit={create}>
      <h2>{ar ? "بيانات المريض" : "Patient details"}</h2>
      <label>{ar ? "الاسم الكامل" : "Full name"}<input value={form.fullName} onChange={event => update("fullName", event.target.value)} required minLength={2} maxLength={180} /></label>
      <div className="patient-form-grid">
        <label>{ar ? "تاريخ الميلاد" : "Date of birth"}<input type="date" value={form.dateOfBirth} onChange={event => update("dateOfBirth", event.target.value)} /></label>
        <label>{ar ? "النوع" : "Sex"}<select value={form.sex} onChange={event => update("sex", event.target.value)}><option value="unknown">{ar ? "غير محدد" : "Unknown"}</option><option value="female">{ar ? "أنثى" : "Female"}</option><option value="male">{ar ? "ذكر" : "Male"}</option></select></label>
        <label>{ar ? "رقم الهاتف" : "Phone"}<input value={form.phone} onChange={event => update("phone", event.target.value)} maxLength={30} /></label>
        <label>{ar ? "الرقم القومي" : "National ID"}<input value={form.nationalId} onChange={event => update("nationalId", event.target.value)} maxLength={30} autoComplete="off" /></label>
        <label>{ar ? "العنوان" : "Address"}<input value={form.address} onChange={event => update("address", event.target.value)} maxLength={300} /></label>
        <label>{ar ? "اسم جهة الاتصال للطوارئ" : "Emergency contact name"}<input value={form.emergencyContactName} onChange={event => update("emergencyContactName", event.target.value)} maxLength={180} /></label>
        <label>{ar ? "هاتف الطوارئ" : "Emergency phone"}<input value={form.emergencyContactPhone} onChange={event => update("emergencyContactPhone", event.target.value)} maxLength={30} /></label>
      </div>
      {duplicates.length > 0 && <div className="notice"><AlertTriangle size={19}/><div><b>{ar ? "ملفات مشابهة موجودة" : "Similar records found"}</b><span>{ar ? "راجع القائمة ثم أكد الحفظ إن كان المريض مختلفاً فعلاً." : "Review the list, then confirm only if this really is a different person."}</span></div></div>}
      {duplicates.length > 0 && <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>MRN</th><th>{ar ? "الاسم" : "Name"}</th><th>{ar ? "الهاتف" : "Phone"}</th><th>{ar ? "سبب التشابه" : "Match"}</th></tr></thead><tbody>
        {duplicates.map(item => <tr key={item.id}><td><b>{item.mrn}</b></td><td>{item.fullName}</td><td>{item.phone ?? "—"}</td><td>{reasonLabels[item.matchReason]?.[ar ? "ar" : "en"] ?? item.matchReason}</td></tr>)}
      </tbody></table></div>}
      <div className="form-actions">
        <button type="submit" className="primary-action">{ar ? "حفظ الملف" : "Save patient"}</button>
        {duplicates.length > 0 && <button type="button" className="secondary-action" onClick={() => void submitPatient(true)}>{ar ? "تأكيد أنه مريض مختلف" : "Confirm different patient"}</button>}
        <button type="button" className="secondary-action" onClick={() => { setShowForm(false); setDuplicates([]); }}>{ar ? "إلغاء" : "Cancel"}</button>
      </div>
      <small>{ar ? "يُخزّن الرقم القومي كبصمة مشفرة ولا يظهر كنص صريح." : "The national ID is stored as a keyed hash, never as plain text."}</small>
    </form>}
    <div className="patients-toolbar"><label className="search-box"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => event.key === "Enter" && void load()} placeholder={ar ? "ابحث بالاسم أو رقم الملف أو الهاتف" : "Search by name, MRN or phone"} /></label><button className="secondary-action" onClick={() => void load()}><RefreshCw size={15} />{ar ? "بحث / تحديث" : "Search / Refresh"}</button></div>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar ? "رقم الملف" : "MRN"}</th><th>{ar ? "اسم المريض" : "Patient name"}</th><th>{ar ? "تاريخ الميلاد" : "Date of birth"}</th><th>{ar ? "الهاتف" : "Phone"}</th><th>{ar ? "الحالة" : "Status"}</th></tr></thead><tbody>{items.map(patient => <tr key={patient.id}><td><b>{patient.mrn}</b></td><td><span className="patient-name"><UserRound size={15} />{patient.fullName}</span></td><td>{patient.dateOfBirth ?? "—"}</td><td>{patient.phone ?? "—"}</td><td><span className="patient-status">{patient.status}</span></td></tr>)}{!items.length && !loading && <tr><td colSpan={5} className="empty-table">{ar ? "لا توجد ملفات مطابقة" : "No matching patient records"}</td></tr>}</tbody></table>{loading && <div className="table-loading">{ar ? "جارٍ التحميل..." : "Loading..."}</div>}</div>
    <p className="privacy-hint">{ar ? "تأكد من صلاحية الوصول قبل عرض بيانات المرضى. لا تستخدم بيانات حقيقية في بيئة الاختبار." : "Patient information is restricted. Do not use real patient data in test environments."}</p>
  </section>;
}
