import { useEffect,useState } from "react";
import type { FormEvent } from "react";
import { Plus,RefreshCw,Search,UserRound } from "lucide-react";
import { api } from "../api/client";

type Patient={id:string;mrn:string;fullName:string;dateOfBirth:string|null;sex:string;phone:string|null;status:string;createdAt:string};
export default function PatientsPage({token,language}:{token:string;language:"ar"|"en"}){
  const ar=language==="ar";
  const [items,setItems]=useState<Patient[]>([]);
  const [query,setQuery]=useState("");
  const [fullName,setFullName]=useState("");
  const [dateOfBirth,setDateOfBirth]=useState("");
  const [sex,setSex]=useState("unknown");
  const [phone,setPhone]=useState("");
  const [showForm,setShowForm]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  async function load(search=query){setLoading(true);setError("");try{const data=await api<{items:Patient[]}>("/api/patients?q="+encodeURIComponent(search),{},token);setItems(data.items);}catch(e){setError(ar?"تعذر تحميل ملفات المرضى":"Could not load patient records");}finally{setLoading(false);}}
  useEffect(()=>{void load("");},[token]);
  async function create(event:FormEvent){event.preventDefault();setError("");setNotice("");try{const patient=await api<Patient>("/api/patients",{method:"POST",body:JSON.stringify({fullName,dateOfBirth:dateOfBirth||undefined,sex,phone:phone||undefined})},token);setNotice((ar?"تم إنشاء ملف المريض: ":"Patient record created: ")+patient.mrn);setFullName("");setDateOfBirth("");setSex("unknown");setPhone("");setShowForm(false);await load("");}catch(e){setError(ar?"تعذر إنشاء ملف المريض. تحقق من البيانات والصلاحيات.":"Could not create patient. Check the data and your permissions.");}}
  return <section className="page-content">
    <div className="welcome-row"><div><div className="eyebrow">{ar?"إدارة السجلات":"RECORDS MANAGEMENT"}</div><h1>{ar?"ملفات المرضى":"Patient records"}</h1><p>{ar?"تسجيل المرضى والبحث عن ملفاتهم":"Register patients and find existing records"}</p></div><button className="primary-action" onClick={()=>setShowForm(v=>!v)}><Plus size={16}/>{ar?"تسجيل مريض":"Register patient"}</button></div>
    {notice&&<div className="success-message">{notice}</div>}{error&&<div className="login-error">{error}</div>}
    {showForm&&<form className="patient-form" onSubmit={create}>
      <h2>{ar?"بيانات المريض":"Patient details"}</h2>
      <label>{ar?"الاسم الكامل":"Full name"}<input value={fullName} onChange={e=>setFullName(e.target.value)} required minLength={2} maxLength={180}/></label>
      <div className="patient-form-grid"><label>{ar?"تاريخ الميلاد":"Date of birth"}<input type="date" value={dateOfBirth} onChange={e=>setDateOfBirth(e.target.value)}/></label><label>{ar?"النوع":"Sex"}<select value={sex} onChange={e=>setSex(e.target.value)}><option value="unknown">{ar?"غير محدد":"Unknown"}</option><option value="female">{ar?"أنثى":"Female"}</option><option value="male">{ar?"ذكر":"Male"}</option></select></label><label>{ar?"رقم الهاتف":"Phone"}<input value={phone} onChange={e=>setPhone(e.target.value)} maxLength={30}/></label></div>
      <div className="form-actions"><button type="submit" className="primary-action">{ar?"حفظ الملف":"Save patient"}</button><button type="button" className="secondary-action" onClick={()=>setShowForm(false)}>{ar?"إلغاء":"Cancel"}</button></div>
    </form>}
    <div className="patients-toolbar"><label className="search-box"><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==="Enter"&&void load()} placeholder={ar?"ابحث بالاسم أو رقم الملف أو الهاتف":"Search by name, MRN or phone"}/></label><button className="secondary-action" onClick={()=>void load()}><RefreshCw size={15}/>{ar?"بحث / تحديث":"Search / Refresh"}</button></div>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar?"رقم الملف":"MRN"}</th><th>{ar?"اسم المريض":"Patient name"}</th><th>{ar?"تاريخ الميلاد":"Date of birth"}</th><th>{ar?"الهاتف":"Phone"}</th><th>{ar?"الحالة":"Status"}</th></tr></thead><tbody>{items.map(p=><tr key={p.id}><td><b>{p.mrn}</b></td><td><span className="patient-name"><UserRound size={15}/>{p.fullName}</span></td><td>{p.dateOfBirth??"—"}</td><td>{p.phone??"—"}</td><td><span className="patient-status">{p.status}</span></td></tr>)}{!items.length&&!loading&&<tr><td colSpan={5} className="empty-table">{ar?"لا توجد ملفات مطابقة":"No matching patient records"}</td></tr>}</tbody></table>{loading&&<div className="table-loading">{ar?"جارٍ التحميل...":"Loading..."}</div>}</div>
    <p className="privacy-hint">{ar?"تأكد من صلاحية الوصول قبل عرض بيانات المرضى. لا تستخدم بيانات حقيقية في بيئة الاختبار.":"Patient information is restricted. Do not use real patient data in test environments."}</p>
  </section>;
}
