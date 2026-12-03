import { useState } from "react";
import type { FormEvent } from "react";
import { HeartPulse } from "lucide-react";
import { api } from "../api/client";

const errors: Record<string, [string, string]> = {
  not_found: ["رمز التهيئة غير صحيح أو غير مفعّل على الخادم", "Setup token is wrong or not enabled on the server"],
  bootstrap_already_used: ["تم إنشاء مدير النظام من قبل. سجّل الدخول بحسابه", "An administrator already exists. Sign in with that account"],
  username_min_4_password_min_12_and_display_name_required: ["اسم المستخدم 4 أحرف على الأقل وكلمة المرور 12 حرفًا على الأقل", "Username needs 4+ characters and password 12+"],
  http_429: ["محاولات كثيرة. حاول بعد 15 دقيقة", "Too many attempts. Try again in 15 minutes"],
};

export default function SetupAdmin({ language }: { language: "ar" | "en" }) {
  const ar = language === "ar";
  const [token, setToken] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await api("/api/auth/bootstrap-admin", { method: "POST", body: JSON.stringify({ bootstrapToken: token.trim(), username, password, displayName }) });
      setDone(true);
    } catch (e) {
      const known = errors[e instanceof Error ? e.message : ""];
      setError(known ? known[ar ? 0 : 1] : (ar ? "تعذر الاتصال بالخادم" : "Could not reach the server"));
    } finally { setBusy(false); }
  }

  function toLogin() { window.location.hash = ""; window.location.reload(); }

  return <main className="login-screen" dir={ar ? "rtl" : "ltr"}>
    <form className="login-card" onSubmit={submit}>
      <div className="login-mark"><HeartPulse size={28} /></div>
      <h1>{ar ? "إنشاء مدير النظام" : "Create system administrator"}</h1>
      {done ? <>
        <div className="success-message">{ar ? "تم إنشاء الحساب." : "Account created."}</div>
        <button type="button" onClick={toLogin}>{ar ? "تسجيل الدخول" : "Sign in"}</button>
      </> : <>
        <label>{ar ? "رمز التهيئة" : "Setup token"}<input autoComplete="off" value={token} onChange={e => setToken(e.target.value)} required /></label>
        <label>{ar ? "الاسم" : "Display name"}<input value={displayName} onChange={e => setDisplayName(e.target.value)} required /></label>
        <label>{ar ? "اسم المستخدم" : "Username"}<input autoComplete="username" autoCapitalize="none" value={username} onChange={e => setUsername(e.target.value)} required minLength={4} /></label>
        <label>{ar ? "كلمة المرور" : "Password"}<input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} /></label>
        {error && <div className="login-error">{error}</div>}
        <button type="submit" disabled={busy}>{busy ? (ar ? "جارٍ الإنشاء..." : "Creating...") : (ar ? "إنشاء الحساب" : "Create account")}</button>
      </>}
    </form>
  </main>;
}
