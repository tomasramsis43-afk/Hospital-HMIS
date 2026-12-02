import { useState } from "react";
import type { FormEvent } from "react";
import { HeartPulse, LockKeyhole } from "lucide-react";
import { signIn, type SessionUser } from "../api/client";

export default function Login({onSuccess,language}:{onSuccess:(token:string,user:SessionUser)=>void;language:"ar"|"en"}){
  const ar=language==="ar";
  const [username,setUsername]=useState("");
  const [password,setPassword]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function submit(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");
    try{const result=await signIn(username,password);onSuccess(result.accessToken,result.user);}
    catch(e){setError(ar?"تعذر تسجيل الدخول. راجع اسم المستخدم وكلمة المرور.":"Unable to sign in. Check your username and password.");}
    finally{setBusy(false);}
  }
  return <main className="login-screen" dir={ar?"rtl":"ltr"}>
    <form className="login-card" onSubmit={submit}>
      <div className="login-mark"><HeartPulse size={28}/></div>
      <h1>{ar?"نظام إدارة المستشفى":"Hospital Management System"}</h1>
      <p>{ar?"سجّل الدخول للمتابعة إلى النظام":"Sign in to continue"}</p>
      <label>{ar?"اسم المستخدم":"Username"}<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required minLength={4}/></label>
      <label>{ar?"كلمة المرور":"Password"}<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
      {error&&<div className="login-error">{error}</div>}
      <button type="submit" disabled={busy}>{busy?(ar?"جارٍ الدخول...":"Signing in..."):(ar?"تسجيل الدخول":"Sign in")} <LockKeyhole size={16}/></button>
      <small>{ar?"الدخول مخصص للموظفين المصرح لهم فقط":"Authorized staff only"}</small>
    </form>
  </main>;
}
