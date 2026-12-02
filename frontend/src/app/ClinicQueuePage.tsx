import {useEffect,useState} from "react";
import {api} from "../api/client";
type Clinic={id:string;name_ar:string;name_en:string};
type QueueItem={visit_id:string;visit_number:string;queue_number:string;mrn:string;patient_name:string;provider_name:string;service_name:string;created_at:string};
export default function ClinicQueuePage({token,language}:{token:string;language:"ar"|"en"}){
 const ar=language==="ar";
 const [clinics,setClinics]=useState<Clinic[]>([]);
 const [clinic,setClinic]=useState("");
 const [items,setItems]=useState<QueueItem[]>([]);
 const [queueDate,setQueueDate]=useState("");
 const [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 const [lastUpdated,setLastUpdated]=useState("");
 async function loadClinics(){
  try{const result=await api<{items:Clinic[]}>("/api/catalog/clinics",{},token);setClinics(result.items);if(!clinic&&result.items[0])setClinic(result.items[0].id);}
  catch{setError(ar?"تعذر تحميل العيادات":"Could not load clinics");}
 }
 async function loadQueue(){
  if(!clinic)return;
  setBusy(true);setError("");
  try{const result=await api<{items:QueueItem[];queueDate:string}>("/api/clinics/"+encodeURIComponent(clinic)+"/queue",{},token);setItems(result.items);setQueueDate(result.queueDate);setLastUpdated(new Date().toLocaleTimeString(ar?"ar":"en"));}
  catch{setError(ar?"تعذر تحميل قائمة انتظار العيادة":"Could not load clinic waiting queue");}
  finally{setBusy(false);}
 }
 useEffect(()=>{void loadClinics();},[token]);
 useEffect(()=>{if(!clinic)return;void loadQueue();const timer=window.setInterval(()=>{void loadQueue();},15000);return()=>window.clearInterval(timer);},[clinic,token]);
 const selectedClinic=clinics.find(x=>x.id===clinic);
 return <section className="page-content">
  <div className="welcome-row"><div><div className="eyebrow">{ar?"متابعة الأقسام":"DEPARTMENT FLOW"}</div><h1>{ar?"قائمة انتظار العيادات":"Clinic waiting queue"}</h1><p>{ar?"تظهر الزيارات بعد تأكيد التحصيل فقط، ليذهب المريض مباشرة إلى العيادة المحددة":"Only paid visits appear here, ready for the patient to proceed directly to the assigned clinic"}</p></div><button className="secondary-action" onClick={()=>void loadQueue()} disabled={busy}>{ar?"تحديث القائمة":"Refresh queue"}</button></div>
  {error&&<div className="login-error">{error}</div>}
  <div className="patient-form"><label>{ar?"اختر العيادة":"Select clinic"}<select value={clinic} onChange={e=>setClinic(e.target.value)}><option value="">{ar?"اختر العيادة":"Select clinic"}</option>{clinics.map(x=><option key={x.id} value={x.id}>{ar?x.name_ar:x.name_en}</option>)}</select></label>
   <div className="section-heading"><h2>{selectedClinic?(ar?selectedClinic.name_ar:selectedClinic.name_en):(ar?"العيادة":"Clinic")}</h2><span>{queueDate}{lastUpdated?` • ${ar?"آخر تحديث":"Updated"} ${lastUpdated}`:""}</span></div>
   <div className="stats-grid"><article className="stat-card"><div className="stat-label">{ar?"عدد المنتظرين":"Waiting patients"}</div><div className="stat-value">{items.length}</div><div className="stat-note">{ar?"زيارات مؤكدة الدفع":"Confirmed paid visits"}</div></article></div>
  </div>
  <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar?"رقم الدور":"Queue"}</th><th>{ar?"المريض":"Patient"}</th><th>MRN</th><th>{ar?"الطبيب المحدد":"Assigned provider"}</th><th>{ar?"الخدمة":"Service"}</th><th>{ar?"رقم الزيارة":"Visit"}</th></tr></thead><tbody>{items.map(x=><tr key={x.visit_id}><td><b>{x.queue_number}</b></td><td>{x.patient_name}</td><td>{x.mrn}</td><td>{x.provider_name}</td><td>{x.service_name}</td><td>{x.visit_number}</td></tr>)}{!items.length&&<tr><td colSpan={6} className="empty-table">{busy?(ar?"جارٍ تحميل القائمة...":"Loading queue..."):(ar?"لا توجد زيارات مدفوعة بانتظار الكشف":"No paid visits waiting for consultation")}</td></tr>}</tbody></table></div>
 </section>;
}
