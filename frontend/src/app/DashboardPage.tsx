import { useEffect, useState } from "react";
import { Activity, ArrowDownLeft, CalendarDays, CreditCard, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { api, formatMinor } from "../api/client";

type Summary = {
  date: string;
  generatedAt: string;
  currencyCode: string | null;
  counts: {
    visitsToday: number;
    waitingForConsultation: number;
    paymentsToday: number;
    activePatients: number;
    pendingRefunds: number;
  };
  collectionsTodayMinor: number;
  queue: { id: string; visit_number: string; queue_number: string; patient_name: string; mrn: string; clinic_name: string; provider_name: string }[];
  activity: { action: string; entity_type: string; entity_id: string; created_at: string; actor_name: string }[];
};

const actionLabels: Record<string, { ar: string; en: string }> = {
  "payment.collected": { ar: "تحصيل دفعة", en: "Payment collected" },
  "visit.created": { ar: "زيارة جديدة", en: "New visit" },
  "patient.created": { ar: "ملف مريض جديد", en: "Patient registered" },
  "patient.updated": { ar: "تحديث بيانات مريض", en: "Patient updated" },
  "patient.merged": { ar: "دمج ملفات مرضى", en: "Patient records merged" },
  "refund.requested": { ar: "طلب استرداد", en: "Refund requested" },
  "refund.reviewed": { ar: "مراجعة استرداد", en: "Refund reviewed" },
  "refund.paid": { ar: "رد مبلغ", en: "Refund paid" },
  "cashier_shift.opened": { ar: "فتح وردية", en: "Shift opened" },
  "cashier_shift.expense_recorded": { ar: "مصروف وردية", en: "Shift expense" },
  "cashier_shift.closed": { ar: "إغلاق وردية", en: "Shift closed" },
  "cashier_shift.approved": { ar: "اعتماد وردية", en: "Shift approved" },
  "doctor_waiver.approved": { ar: "اعتماد تنازل طبيب", en: "Doctor waiver approved" },
  "doctor_waiver.executed": { ar: "تنفيذ تنازل طبيب", en: "Doctor waiver executed" },
  "accounting.journal.posted": { ar: "ترحيل قيد محاسبي", en: "Journal posted" },
  "accounting.journal.reversed": { ar: "عكس قيد محاسبي", en: "Journal reversed" },
  "accounting.period.closed": { ar: "إغلاق فترة محاسبية", en: "Period closed" },
  "service_case.created": { ar: "حالة تقسيط جديدة", en: "Installment case created" },
  "service_case.session_status_changed": { ar: "تحديث جلسة تقسيط", en: "Installment session updated" },
};

export default function DashboardPage({ token, language, onNavigate }: { token: string; language: "ar" | "en"; onNavigate: (key: string) => void }) {
  const ar = language === "ar";
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await api<Summary>("/api/dashboard/summary", {}, token));
    } catch {
      setError(ar ? "تعذر تحميل مؤشرات التشغيل من الخادم." : "Could not load operating indicators from the server.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [token]);

  const currency = data?.currencyCode ?? "EGP";
  const dateLabel = data?.date
    ? new Date(`${data.date}T12:00:00`).toLocaleDateString(ar ? "ar-EG" : "en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric" })
    : "";
  const cards = [
    { label: ar ? "زيارات اليوم" : "Today's visits", value: data ? String(data.counts.visitsToday) : "—", note: dateLabel, icon: CalendarDays, tone: "blue" },
    { label: ar ? "بانتظار الكشف" : "Waiting for consultation", value: data ? String(data.counts.waitingForConsultation) : "—", note: ar ? "حسب حالة الزيارة الحالية" : "Based on live visit status", icon: Users, tone: "amber" },
    { label: ar ? "تحصيلات اليوم" : "Today's collections", value: data ? formatMinor(data.collectionsTodayMinor, currency, language) : "—", note: data ? (ar ? `${data.counts.paymentsToday} عملية دفع` : `${data.counts.paymentsToday} payments`) : "", icon: CreditCard, tone: "green" },
    { label: ar ? "ملفات المرضى النشطة" : "Active patient records", value: data ? String(data.counts.activePatients) : "—", note: data ? (ar ? `${data.counts.pendingRefunds} طلب استرداد معلق` : `${data.counts.pendingRefunds} pending refunds`) : "", icon: ShieldCheck, tone: "violet" },
  ];

  return <section className="page-content">
    <div className="welcome-row"><div><div className="eyebrow">{dateLabel}</div><h1>{ar ? "ملخص اليوم" : "Today's overview"}</h1><p>{ar ? "مؤشرات مباشرة من قاعدة بيانات المستشفى" : "Live indicators from the hospital database"}</p></div><button className="secondary-action" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/>{ar ? "تحديث" : "Refresh"}</button></div>
    {error && <div className="login-error">{error}</div>}
    {!error && <div className="notice"><ShieldCheck size={19}/><div><b>{ar ? "بيئة تشغيل" : "Operating environment"}</b><span>{loading ? (ar ? "جارٍ تحميل البيانات..." : "Loading data...") : (ar ? "كل الأرقام مستخرجة من البيانات الفعلية" : "Every figure is derived from real data")}</span></div></div>}
    <div className="section-heading"><h2>{ar ? "مؤشرات الأداء" : "Key indicators"}</h2><span>{data ? (ar ? `آخر تحديث ${new Date(data.generatedAt).toLocaleTimeString(ar ? "ar-EG" : "en-GB")}` : `Updated ${new Date(data.generatedAt).toLocaleTimeString("en-GB")}`) : ""}</span></div>
    <div className="stats-grid">{cards.map(({ label, value, note, icon: Icon, tone }) => <article className="stat-card" key={label}><div className={"stat-icon " + tone}><Icon size={20}/></div><div className="stat-label">{label}</div><div className="stat-value">{value}</div><div className="stat-note">{note}</div></article>)}</div>
    <div className="section-heading"><h2>{ar ? "إجراءات سريعة" : "Quick actions"}</h2></div>
    <div className="quick-grid">
      <button onClick={() => onNavigate("patients")}><b>{ar ? "تسجيل مريض" : "Register patient"}</b><small>{ar ? "ملف جديد مع كشف التكرار" : "New record with duplicate detection"}</small></button>
      <button onClick={() => onNavigate("reception")}><b>{ar ? "فتح زيارة" : "Open visit"}</b><small>{ar ? "تجهيز زيارة في الاستقبال" : "Prepare a reception visit"}</small></button>
      <button onClick={() => onNavigate("cashier")}><b>{ar ? "شاشة الخزنة" : "Cashier"}</b><small>{ar ? "الوردية والتحصيل والإيصالات" : "Shift, payments and receipts"}</small></button>
    </div>
    <div className="bottom-grid">
      <article className="panel">
        <div className="panel-title"><h2>{ar ? "قائمة الانتظار" : "Waiting queue"}</h2><span className="muted-tag">{data ? `${data.queue.length} / ${data.counts.waitingForConsultation}` : "—"}</span></div>
        {data && data.queue.length ? <div className="patients-table-wrap" style={{ marginTop: 10 }}>
          <table className="patients-table"><thead><tr><th>{ar ? "الدور" : "Queue"}</th><th>{ar ? "المريض" : "Patient"}</th><th>{ar ? "العيادة" : "Clinic"}</th></tr></thead><tbody>
            {data.queue.map(row => <tr key={row.id}><td><b>{row.queue_number}</b></td><td>{row.patient_name}<small>{row.mrn}</small></td><td>{row.clinic_name}</td></tr>)}
          </tbody></table>
        </div> : <div className="empty-state"><div><Users size={25}/></div><b>{loading ? (ar ? "جارٍ التحميل" : "Loading") : (ar ? "لا توجد حالات بانتظار الكشف" : "No patients waiting")}</b><p>{ar ? "تظهر الحالات بعد سداد الزيارة." : "Patients appear after the visit is paid."}</p></div>}
      </article>
      <article className="panel">
        <div className="panel-title"><h2>{ar ? "آخر النشاطات" : "Recent activity"}</h2><ArrowDownLeft size={17}/></div>
        {data && data.activity.length ? <div className="patients-table-wrap" style={{ marginTop: 10 }}>
          <table className="patients-table"><tbody>
            {data.activity.map((row, index) => <tr key={`${row.entity_id}-${index}`}><td><Activity size={13}/> {actionLabels[row.action]?.[ar ? "ar" : "en"] ?? row.action}<small>{row.actor_name} · {new Date(row.created_at).toLocaleTimeString(ar ? "ar-EG" : "en-GB")}</small></td></tr>)}
          </tbody></table>
        </div> : <div className="empty-state compact"><div><Activity size={23}/></div><p>{ar ? "لا توجد نشاطات مسجلة بعد." : "No audited activity yet."}</p></div>}
      </article>
    </div>
  </section>;
}
