import { useEffect,useState } from "react";
import type { FormEvent } from "react";
import { Plus,RefreshCw,ShieldCheck,UserCog } from "lucide-react";
import { api } from "../api/client";

type UserRow={id:string;username:string;display_name:string;role:string;is_active:number;failed_login_count:number;locked_until:string|null;discount_limit_minor:number;discount_limit_bps:number};
type Clinic={id:string;code:string;name_ar:string;name_en:string};
type Provider={id:string;staff_code:string;display_name:string;specialty_clinic_id:string};
type Service={id:string;code:string;name_ar:string;name_en:string;price_minor:number;currency_code:string};
type ReceiptBook={id:string;book_code:string;sequence_from:number;sequence_to:number;last_used_sequence:number|null;assigned_to:string;status:string;assigned_username:string;assigned_name:string;used_count:number;remaining_count:number};
const roles=["system_admin","emergency","medical_director","reception","cashier","medical_records","lab","radiology","pharmacy","finance","auditor"];
export default function AdminPage({token,language}:{token:string;language:"ar"|"en"}){
  const ar=language==="ar";
  const [users,setUsers]=useState<UserRow[]>([]);
  const [clinics,setClinics]=useState<Clinic[]>([]);
  const [providers,setProviders]=useState<Provider[]>([]);
  const [services,setServices]=useState<Service[]>([]);
  const [books,setBooks]=useState<ReceiptBook[]>([]);
  const [bookCode,setBookCode]=useState("");const [sequenceFrom,setSequenceFrom]=useState("1");const [sequenceTo,setSequenceTo]=useState("100");const [assignedCashier,setAssignedCashier]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [username,setUsername]=useState("");const [password,setPassword]=useState("");const [displayName,setDisplayName]=useState("");const [role,setRole]=useState("reception");
  const [clinicCode,setClinicCode]=useState("");const [clinicAr,setClinicAr]=useState("");const [clinicEn,setClinicEn]=useState("");
  const [staffCode,setStaffCode]=useState("");const [providerName,setProviderName]=useState("");const [providerClinic,setProviderClinic]=useState("");
  const [serviceCode,setServiceCode]=useState("");const [serviceAr,setServiceAr]=useState("");const [serviceEn,setServiceEn]=useState("");const [price,setPrice]=useState("0");const [currency,setCurrency]=useState("SAR");const [effective,setEffective]=useState(new Date().toISOString().slice(0,10));
  async function load(){
    setBusy(true);setError("");
    try{
      const [u,c,p,s,b]=await Promise.all([
        api<{items:UserRow[]}>("/api/admin/users",{},token),
        api<{items:Clinic[]}>("/api/catalog/clinics",{},token),
        api<{items:Provider[]}>("/api/catalog/providers",{},token),
        api<{items:Service[]}>("/api/catalog/services",{},token)
      ]);
      setUsers(u.items);setClinics(c.items);setProviders(p.items);setServices(s.items);setBooks(b.items);\n      if(!assignedCashier&&u.items.some(x=>x.role==="cashier"&&Number(x.is_active)===1))setAssignedCashier(u.items.find(x=>x.role==="cashier"&&Number(x.is_active)===1)!.id);
      if(!providerClinic&&c.items.length)setProviderClinic(c.items[0].id);
    }catch(e){setError(ar?"تعذر تحميل بيانات الإدارة. تحقق من صلاحيات المدير واتصال الخادم.":"Could not load administration data. Check administrator access and API connectivity.");}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load();},[token]);
  async function submit(event:FormEvent,fn:()=>Promise<unknown>,success:string){
    event.preventDefault();setError("");setNotice("");
    try{await fn();setNotice(success);await load();}
    catch(e){setError(ar?"تعذر تنفيذ العملية. راجع البيانات وتأكد من عدم تكرار الكود أو اسم المستخدم.":"Operation failed. Check the data and ensure the code or username is unique.");}
  }
  async function toggleUser(user:UserRow){
    setError("");setNotice("");
    try{await api("/api/admin/users/"+user.id+"/status",{method:"PATCH",body:JSON.stringify({isActive:!user.is_active})},token);setNotice(ar?"تم تحديث حالة المستخدم":"User status updated");await load();}
    catch(e){setError(ar?"تعذر تغيير حالة المستخدم. لا يمكن تعطيل آخر مدير نشط أو حسابك الحالي.":"Could not change user status. The last active admin and your current account cannot be deactivated.");}
  }
  return <section className="page-content" dir={ar?"rtl":"ltr"}>
    <div className="welcome-row"><div><div className="eyebrow">{ar?"إدارة النظام والصلاحيات":"SYSTEM ADMINISTRATION"}</div><h1>{ar?"إدارة المستشفى":"Hospital administration"}</h1><p>{ar?"إدارة الموظفين والعيادات والأطباء والخدمات والأسعار":"Manage staff, clinics, providers, services and pricing"}</p></div><button className="secondary-action" onClick={()=>void load()} disabled={busy}><RefreshCw size={15}/>{ar?"تحديث":"Refresh"}</button></div>
    {notice&&<div className="success-message">{notice}</div>}{error&&<div className="login-error">{error}</div>}
    <div className="section-heading"><h2><UserCog size={18}/>{ar?"حسابات الموظفين":"Staff accounts"}</h2><span>{users.length} {ar?"حساب":"accounts"}</span></div>
    <form className="patient-form" onSubmit={e=>void submit(e,()=>api("/api/admin/users",{method:"POST",body:JSON.stringify({username,password,displayName,role})},token),ar?"تم إنشاء حساب الموظف":"Staff account created")}>
      <h2>{ar?"إنشاء حساب موظف":"Create staff account"}</h2>
      <div className="form-grid">
        <label>{ar?"اسم المستخدم":"Username"}<input value={username} onChange={e=>setUsername(e.target.value)} required minLength={4} maxLength={80}/></label>
        <label>{ar?"كلمة المرور (12 حرفاً على الأقل)":"Password (12+ characters)"}<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required minLength={12} maxLength={256}/></label>
        <label>{ar?"اسم الموظف":"Display name"}<input value={displayName} onChange={e=>setDisplayName(e.target.value)} required maxLength={160}/></label>
        <label>{ar?"الدور الوظيفي":"Role"}<select value={role} onChange={e=>setRole(e.target.value)}>{roles.map(r=><option key={r} value={r}>{r}</option>)}</select></label>
      </div><button className="primary-action" type="submit"><Plus size={15}/>{ar?"إنشاء الحساب":"Create account"}</button>
    </form>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar?"المستخدم":"Username"}</th><th>{ar?"الاسم":"Name"}</th><th>{ar?"الدور":"Role"}</th><th>{ar?"الحالة":"Status"}</th><th>{ar?"محاولات فاشلة":"Failed logins"}</th><th>{ar?"إجراء":"Action"}</th></tr></thead><tbody>{users.map(u=><tr key={u.id}><td><b>{u.username}</b></td><td>{u.display_name}</td><td>{u.role}</td><td>{Number(u.is_active)===1?(ar?"نشط":"Active"):(ar?"معطل":"Disabled")}</td><td>{u.failed_login_count}</td><td><button className="secondary-action" onClick={()=>void toggleUser(u)}>{Number(u.is_active)===1?(ar?"تعطيل":"Deactivate"):(ar?"تفعيل":"Activate")}</button></td></tr>)}{!users.length&&<tr><td colSpan={6} className="empty-table">{ar?"لا توجد حسابات":"No users found"}</td></tr>}</tbody></table></div>
    <div className="section-heading"><h2><ShieldCheck size={18}/>{ar?"العيادات والخدمات الطبية":"Clinics and service catalog"}</h2></div>
    <div className="bottom-grid">
      <form className="patient-form" onSubmit={e=>void submit(e,()=>api("/api/admin/clinics",{method:"POST",body:JSON.stringify({code:clinicCode,nameAr:clinicAr,nameEn:clinicEn})},token),ar?"تمت إضافة العيادة":"Clinic created")}>
        <h2>{ar?"إضافة عيادة":"Add clinic"}</h2><label>{ar?"الكود":"Code"}<input value={clinicCode} onChange={e=>setClinicCode(e.target.value)} required/></label><label>{ar?"الاسم بالعربية":"Arabic name"}<input value={clinicAr} onChange={e=>setClinicAr(e.target.value)} required/></label><label>{ar?"الاسم بالإنجليزية":"English name"}<input value={clinicEn} onChange={e=>setClinicEn(e.target.value)} required/></label><button className="primary-action" type="submit"><Plus size={15}/>{ar?"حفظ العيادة":"Save clinic"}</button>
      </form>
      <form className="patient-form" onSubmit={e=>void submit(e,()=>api("/api/admin/providers",{method:"POST",body:JSON.stringify({staffCode,displayName:providerName,clinicId:providerClinic})},token),ar?"تمت إضافة الطبيب":"Provider created")}>
        <h2>{ar?"إضافة طبيب":"Add provider"}</h2><label>{ar?"كود الطبيب":"Staff code"}<input value={staffCode} onChange={e=>setStaffCode(e.target.value)} required/></label><label>{ar?"اسم الطبيب":"Provider name"}<input value={providerName} onChange={e=>setProviderName(e.target.value)} required/></label><label>{ar?"العيادة":"Clinic"}<select value={providerClinic} onChange={e=>setProviderClinic(e.target.value)} required>{clinics.map(c=><option key={c.id} value={c.id}>{ar?c.name_ar:c.name_en}</option>)}</select></label><button className="primary-action" type="submit" disabled={!clinics.length}><Plus size={15}/>{ar?"حفظ الطبيب":"Save provider"}</button>
      </form>
      <form className="patient-form" onSubmit={e=>void submit(e,()=>api("/api/admin/services",{method:"POST",body:JSON.stringify({code:serviceCode,nameAr:serviceAr,nameEn:serviceEn,priceMinor:Number(price),currencyCode:currency,effectiveFrom:effective})},token),ar?"تمت إضافة الخدمة والسعر":"Service and price created")}>
        <h2>{ar?"إضافة خدمة وسعر":"Add service and price"}</h2><label>{ar?"كود الخدمة":"Service code"}<input value={serviceCode} onChange={e=>setServiceCode(e.target.value)} required/></label><label>{ar?"الاسم بالعربية":"Arabic name"}<input value={serviceAr} onChange={e=>setServiceAr(e.target.value)} required/></label><label>{ar?"الاسم بالإنجليزية":"English name"}<input value={serviceEn} onChange={e=>setServiceEn(e.target.value)} required/></label><div className="form-grid"><label>{ar?"السعر بالوحدة الصغرى (هللة)":"Price in minor units (halalas)"}<input type="number" min="0" step="1" value={price} onChange={e=>setPrice(e.target.value)} required/></label><label>{ar?"العملة":"Currency"}<select value={currency} onChange={e=>setCurrency(e.target.value)}><option value="SAR">SAR</option><option value="EGP">EGP</option><option value="USD">USD</option></select></label><label>{ar?"ساري من":"Effective from"}<input type="date" value={effective} onChange={e=>setEffective(e.target.value)} required/></label></div><button className="primary-action" type="submit"><Plus size={15}/>{ar?"حفظ الخدمة":"Save service"}</button>
      </form>
    </div>
    <div className="section-heading"><h2>{ar?"إدارة دفاتر الإيصالات الورقية":"Paper receipt book management"}</h2><span>{books.length} {ar?"دفتر":"books"}</span></div>
    <form className="patient-form" onSubmit={e=>void submit(e,()=>api("/api/admin/receipt-books",{method:"POST",body:JSON.stringify({bookCode,sequenceFrom:Number(sequenceFrom),sequenceTo:Number(sequenceTo),assignedTo:assignedCashier})},token),ar?"تم تسجيل الدفتر وتسليمه لأمين الخزنة":"Receipt book registered and assigned")}>
      <h2>{ar?"تسجيل دفتر جديد وتسليمه":"Register and assign a new book"}</h2>
      <div className="form-grid">
        <label>{ar?"رقم / كود الدفتر":"Book code"}<input value={bookCode} onChange={e=>setBookCode(e.target.value)} required maxLength={80}/></label>
        <label>{ar?"أول رقم تسلسلي":"First sequence"}<input type="number" min="1" step="1" value={sequenceFrom} onChange={e=>setSequenceFrom(e.target.value)} required/></label>
        <label>{ar?"آخر رقم تسلسلي":"Last sequence"}<input type="number" min={sequenceFrom} step="1" value={sequenceTo} onChange={e=>setSequenceTo(e.target.value)} required/></label>
        <label>{ar?"أمين الخزنة المستلم":"Assigned cashier"}<select value={assignedCashier} onChange={e=>setAssignedCashier(e.target.value)} required><option value="">{ar?"اختر أمين الخزنة":"Select cashier"}</option>{users.filter(u=>u.role==="cashier"&&Number(u.is_active)===1).map(u=><option key={u.id} value={u.id}>{u.display_name} ({u.username})</option>)}</select></label>
      </div>
      <button className="primary-action" type="submit" disabled={!assignedCashier||Number(sequenceTo)<Number(sequenceFrom)}><Plus size={15}/>{ar?"تسجيل وتسليم الدفتر":"Register and assign book"}</button>
    </form>
    <div className="patients-table-wrap"><table className="patients-table"><thead><tr><th>{ar?"الدفتر":"Book"}</th><th>{ar?"النطاق":"Sequence range"}</th><th>{ar?"المستخدم / المتبقي":"Used / remaining"}</th><th>{ar?"أمين الخزنة":"Cashier"}</th><th>{ar?"الحالة":"Status"}</th><th>{ar?"إجراء":"Action"}</th></tr></thead><tbody>{books.map(b=><tr key={b.id}><td><b>{b.book_code}</b></td><td>{b.sequence_from} – {b.sequence_to}</td><td>{b.used_count} / {b.remaining_count}</td><td>{b.assigned_name} ({b.assigned_username})</td><td>{b.status}</td><td>{b.status==="active"?<button className="secondary-action" onClick={()=>void submit(new Event("submit") as unknown as FormEvent,()=>api("/api/admin/receipt-books/"+b.id+"/status",{method:"PATCH",body:JSON.stringify({status:"closed"})},token),ar?"تم إغلاق الدفتر":"Book closed")}>{ar?"إغلاق الدفتر":"Close book"}</button>:b.status==="closed"?<button className="secondary-action" onClick={()=>void submit(new Event("submit") as unknown as FormEvent,()=>api("/api/admin/receipt-books/"+b.id+"/status",{method:"PATCH",body:JSON.stringify({status:"under_review"})},token),ar?"تم تحويل الدفتر للمراجعة":"Send for review")}>{ar?"مراجعة":"Review"}</button>:b.status==="under_review"?<button className="secondary-action" onClick={()=>void submit(new Event("submit") as unknown as FormEvent,()=>api("/api/admin/receipt-books/"+b.id+"/status",{method:"PATCH",body:JSON.stringify({status:"returned"})},token),ar?"تم تسجيل إرجاع الدفتر":"Mark as returned")}>{ar?"تسجيل الإرجاع":"Mark returned"}</button>:<span>—</span>}</td></tr>)}{!books.length&&<tr><td colSpan={6} className="empty-table">{ar?"لا توجد دفاتر مسجلة":"No receipt books registered"}</td></tr>}</tbody></table></div>
    <div className="section-heading"><h2>{ar?"البيانات المسجلة":"Configured records"}</h2></div>
    <div className="bottom-grid"><article className="panel"><div className="panel-title"><h2>{ar?"العيادات":"Clinics"}</h2><b>{clinics.length}</b></div>{clinics.map(c=><div className="pharmacy-item" key={c.id}><b>{ar?c.name_ar:c.name_en}</b><small>{c.code}</small></div>)}</article><article className="panel"><div className="panel-title"><h2>{ar?"الأطباء":"Providers"}</h2><b>{providers.length}</b></div>{providers.map(p=><div className="pharmacy-item" key={p.id}><b>{p.display_name}</b><small>{p.staff_code}</small></div>)}</article><article className="panel"><div className="panel-title"><h2>{ar?"الخدمات":"Services"}</h2><b>{services.length}</b></div>{services.map(s=><div className="pharmacy-item" key={s.id}><b>{ar?s.name_ar:s.name_en}</b><small>{s.code} · {s.price_minor} {s.currency_code}</small></div>)}</article></div>
    <p className="privacy-hint">{ar?"كل عمليات إنشاء وتعطيل المستخدمين تُسجل في سجل التدقيق. لا تشارك كلمات المرور ولا تستخدم بيانات مرضى حقيقية في بيئة التطوير.":"User creation and activation changes are audited. Never share passwords or use real patient data in development."}</p>
  </section>;
}
