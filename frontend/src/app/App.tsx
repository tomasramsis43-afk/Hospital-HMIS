import { useMemo, useState } from "react";
import Login from "./Login";
import SetupAdmin from "./SetupAdmin";
import PatientsPage from "./PatientsPage";
import type { SessionUser } from "../api/client";
import ReceptionPage from "./ReceptionPage";
import CashierPage from "./CashierPage";
import ClinicQueuePage from "./ClinicQueuePage";
import EmergencyPage from "./EmergencyPage";
import RefundsPage from "./RefundsPage";
import DiagnosticsPage from "./DiagnosticsPage";
import MedicalRecordsPage from "./MedicalRecordsPage";
import PrintableFormsPage from "./PrintableFormsPage";
import PharmacyPage from "./PharmacyPage";
import InpatientPage from "./InpatientPage";
import InventoryPage from "./InventoryPage";
import AdminPage from "./AdminPage";
import ServiceCasesPage from "./ServiceCasesPage";
import CommissionPage from "./CommissionPage";
import { Activity, ArrowDownLeft, ArrowUpLeft, Bell, CalendarDays, ChevronDown, ClipboardList, CreditCard, FlaskConical, Globe2, HeartPulse, Layers, LayoutDashboard, Menu, Plus, Search, Settings, ShieldCheck, Siren, Users, Wallet } from "lucide-react";

type Language = "ar" | "en";
const copy = {
  ar: { brand: "مستشفى التخصصي", subtitle: "نظام إدارة المستشفى", overview: "لوحة التحكم", patients: "ملفات المرضى", reception: "الاستقبال والزيارات", cashier: "الخزنة والتحصيل", serviceCases: "الخدمات والتقسيط", commission: "عمولات الأطباء", clinics: "العيادات", lab: "المعمل", radiology: "الأشعة", medicalRecords: "السجلات الطبية", forms: "النماذج الطبية", pharmacy: "الصيدلية", inpatient: "التنويم والأسرة", inventory: "المخازن والمستلزمات", reports: "التقارير", emergency: "الطوارئ", refunds: "الاستردادات", settings: "الإعدادات", today: "ملخص اليوم", visits: "زيارات اليوم", waiting: "بانتظار الكشف", collected: "تحصيلات اليوم", patientsCount: "ملفات مسجلة", quick: "إجراءات سريعة", newPatient: "تسجيل مريض", newVisit: "فتح زيارة", collect: "شاشة الخزنة", queue: "قائمة الانتظار", activity: "آخر النشاطات", activityText: "سيظهر سجل النشاطات بعد ربط خدمات النظام.", status: "النظام التأسيسي", statusText: "واجهة تجريبية — لا تستخدم بيانات مرضى حقيقية", search: "ابحث عن مريض أو رقم ملف...", online: "الخدمات الأساسية", connected: "بانتظار إعداد الاتصال" },
  en: { brand: "Specialist Hospital", subtitle: "Hospital Management System", overview: "Dashboard", patients: "Patient records", reception: "Reception & visits", cashier: "Cashier & payments", serviceCases: "Installment services", commission: "Doctor commissions", clinics: "Clinics", lab: "Laboratory", radiology: "Radiology", medicalRecords: "Medical records", forms: "Clinical forms", pharmacy: "Pharmacy", inpatient: "Inpatient & beds", inventory: "Supplies inventory", reports: "Reports", emergency: "Emergency", refunds: "Refunds", settings: "Settings", today: "Today's overview", visits: "Today's visits", waiting: "Waiting for consultation", collected: "Today's collections", patientsCount: "Registered records", quick: "Quick actions", newPatient: "Register patient", newVisit: "Open visit", collect: "Cashier", queue: "Waiting queue", activity: "Recent activity", activityText: "Activity will appear when system services are connected.", status: "Foundation build", statusText: "Demo interface — never enter real patient data", search: "Search patient or MRN...", online: "Core services", connected: "Connection setup pending" }
};
const nav = [
  { key: "overview", icon: LayoutDashboard }, { key: "patients", icon: Users }, { key: "reception", icon: ClipboardList },
  { key: "cashier", icon: Wallet }, { key: "serviceCases", icon: Layers }, { key: "commission", icon: Wallet }, { key: "clinics", icon: HeartPulse }, { key: "lab", icon: FlaskConical }, { key: "radiology", icon: Activity },
  { key: "medicalRecords", icon: ClipboardList }, { key: "forms", icon: ClipboardList }, { key: "pharmacy", icon: Plus }, { key: "inpatient", icon: HeartPulse }, { key: "inventory", icon: ClipboardList }, { key: "reports", icon: Activity }, { key: "emergency", icon: Siren }, { key: "refunds", icon: Wallet }, { key: "settings", icon: Settings },
] as const;

const navPermissions: Record<string,string[]> = {
  overview:["system_admin","reception","cashier","medical_records","lab","radiology","pharmacy","finance","auditor","emergency","medical_director"],
  patients:["system_admin","reception","medical_records","auditor"],
  reception:["system_admin","reception"],
  cashier:["system_admin","cashier"],
  serviceCases:["system_admin","reception","cashier","finance","auditor","medical_director"],
  clinics:["system_admin","reception"],
  lab:["system_admin","lab"],
  radiology:["system_admin","radiology"],
  medicalRecords:["system_admin","medical_records","medical_director","auditor"],
  forms:["system_admin","medical_records","reception","emergency"],
  pharmacy:["system_admin","pharmacy","medical_records","medical_director","auditor"],
  inpatient:["system_admin","reception","emergency","medical_records","medical_director","auditor"],
  inventory:["system_admin","pharmacy","auditor","medical_director","medical_records","reception","emergency","lab","radiology"],
  commission:["system_admin","finance","auditor","medical_director"],
  reports:["system_admin","finance","auditor","medical_director"],
  emergency:["system_admin","emergency","medical_director","auditor"],
  refunds:["system_admin","reception","cashier","finance","medical_director"],
  settings:["system_admin"]
};

export default function App() {
  const [language, setLanguage] = useState<Language>("ar");
  const [active, setActive] = useState("overview");
  const [query, setQuery] = useState("");
  const [accessToken,setAccessToken] = useState<string | null>(null);
  const [currentUser,setCurrentUser] = useState<SessionUser | null>(null);
  const t = useMemo(() => copy[language], [language]);
  const isArabic = language === "ar";
  if (!accessToken && window.location.hash === "#setup") return <SetupAdmin language={language}/>;
  if (!accessToken) return <Login language={language} onSuccess={(token,user)=>{setAccessToken(token);setCurrentUser(user);}}/>;
  const cards = [
    { label: t.visits, value: "—", note: "لا توجد بيانات متصلة", icon: CalendarDays, tone: "blue" },
    { label: t.waiting, value: "—", note: "بانتظار ربط نظام الدور", icon: Users, tone: "amber" },
    { label: t.collected, value: "—", note: "لا توجد معاملات مالية", icon: CreditCard, tone: "green" },
    { label: t.patientsCount, value: "—", note: "قاعدة البيانات غير مفعلة", icon: ShieldCheck, tone: "violet" },
  ];
  return <div className="app-shell" dir={isArabic ? "rtl" : "ltr"}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><HeartPulse size={23}/></div><div><strong>{t.brand}</strong><span>{t.subtitle}</span></div></div>
      <div className="nav-caption">{isArabic ? "القائمة الرئيسية" : "MAIN MENU"}</div>
      <nav>{nav.filter(item => navPermissions[item.key]?.includes(currentUser?.role ?? "")).map(({key, icon: Icon}) => <button key={key} className={active === key ? "nav-item active" : "nav-item"} onClick={() => setActive(key)}><Icon size={18}/><span>{t[key as keyof typeof t]}</span></button>)}</nav>
      <div className="sidebar-foot"><div className="secure-icon"><ShieldCheck size={18}/></div><div><b>{t.status}</b><small>{t.statusText}</small></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Menu"><Menu size={20}/></button>
        <div className="breadcrumb">{t.overview}<span>/</span><b>{t.today}</b></div>
        <div className="top-actions"><label className="search-box"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder={t.search}/></label><button className="icon-button" aria-label="Notifications"><Bell size={19}/><i/></button><button className="language-button" onClick={() => setLanguage(isArabic ? "en" : "ar")}><Globe2 size={17}/>{isArabic ? "English" : "العربية"}<ChevronDown size={14}/></button><button className="avatar logout-avatar" title={isArabic?"تسجيل الخروج":"Sign out"} onClick={()=>{setAccessToken(null);setCurrentUser(null);setActive("overview");}}> {currentUser?.displayName?.slice(0,2) ?? "HM"} </button></div>
      </header>
      {active === "settings" ? <AdminPage token={accessToken} language={language}/> : active === "patients" ? <PatientsPage token={accessToken} language={language}/> : active === "reception" ? <ReceptionPage token={accessToken} language={language}/> : active === "cashier" ? <CashierPage token={accessToken} language={language}/> : active === "serviceCases" ? <ServiceCasesPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "commission" ? <CommissionPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "clinics" ? <ClinicQueuePage token={accessToken} language={language}/> : active === "emergency" ? <EmergencyPage token={accessToken} language={language}/> : active === "refunds" ? <RefundsPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "lab" ? <DiagnosticsPage token={accessToken} language={language} modality="lab"/> : active === "radiology" ? <DiagnosticsPage token={accessToken} language={language} modality="radiology"/> : active === "medicalRecords" ? <MedicalRecordsPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "forms" ? <PrintableFormsPage language={language}/> : active === "pharmacy" ? <PharmacyPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "inpatient" ? <InpatientPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : active === "inventory" ? <InventoryPage token={accessToken} language={language} role={currentUser?.role ?? ""}/> : <section className="page-content">
        <div className="welcome-row"><div><div className="eyebrow">{isArabic ? "الأربعاء، ٢ ديسمبر ٢٠٢٦" : "Wednesday, December 2, 2026"}</div><h1>{t.today}</h1><p>{isArabic ? "نظرة عامة على مؤشرات التشغيل في المستشفى" : "An overview of hospital operations"}</p></div><div className="live-pill"><span/> {t.connected}</div></div>
        <div className="notice"><ShieldCheck size={19}/><div><b>{isArabic ? "بيئة تطوير تجريبية" : "Development environment"}</b><span>{t.statusText}</span></div></div>
        <div className="section-heading"><h2>{isArabic ? "مؤشرات الأداء" : "Key indicators"}</h2><span>{isArabic ? "تتحدث عند تفعيل الخدمات" : "Updates when services are enabled"}</span></div>
        <div className="stats-grid">{cards.map(({label,value,note,icon:Icon,tone}) => <article className="stat-card" key={label}><div className={"stat-icon "+tone}><Icon size={20}/></div><div className="stat-label">{label}</div><div className="stat-value">{value}</div><div className="stat-note">{note}</div></article>)}</div>
        <div className="section-heading"><h2>{t.quick}</h2></div>
        <div className="quick-grid"><button onClick={() => setActive("patients")}><span className="quick-icon"><Plus size={20}/></span><b>{t.newPatient}</b><small>{isArabic ? "إنشاء ملف مريض جديد" : "Create a new patient record"}</small><ArrowUpLeft size={17}/></button><button onClick={() => setActive("reception")}><span className="quick-icon teal"><ClipboardList size={20}/></span><b>{t.newVisit}</b><small>{isArabic ? "تجهيز زيارة في الاستقبال" : "Prepare a reception visit"}</small><ArrowUpLeft size={17}/></button><button onClick={() => setActive("cashier")}><span className="quick-icon orange"><Wallet size={20}/></span><b>{t.collect}</b><small>{isArabic ? "إدارة التحصيل والإيصالات" : "Payments and receipts"}</small><ArrowUpLeft size={17}/></button></div>
        <div className="bottom-grid"><article className="panel"><div className="panel-title"><h2>{t.queue}</h2><span className="muted-tag">{isArabic ? "غير متصل" : "Not connected"}</span></div><div className="empty-state"><div><Users size={25}/></div><b>{isArabic ? "قائمة الانتظار غير مفعلة بعد" : "Waiting queue is not active yet"}</b><p>{isArabic ? "ستظهر الحالات بعد استكمال الاستقبال والتحصيل." : "Visits will appear after reception and cashier workflows are implemented."}</p></div></article><article className="panel"><div className="panel-title"><h2>{t.activity}</h2><ArrowDownLeft size={17}/></div><div className="empty-state compact"><div><Activity size={23}/></div><p>{t.activityText}</p></div></article></div>
      </section>}
      <footer>{isArabic ? "نظام إدارة المستشفى • إصدار تأسيسي" : "Hospital HMIS • Foundation build"} <span>Secure by design</span></footer>
    </main>
  </div>;
}
