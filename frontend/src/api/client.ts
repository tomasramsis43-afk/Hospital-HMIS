const API_BASE=(import.meta.env.VITE_API_URL as string|undefined)?.replace(/\/$/,"") ?? "http://localhost:8080";
export type SessionUser={id:string;username:string;displayName:string;role:string};
export async function api<T>(path:string,options:RequestInit={},token?:string):Promise<T>{
  const headers=new Headers(options.headers);
  headers.set("Content-Type","application/json");
  if(token) headers.set("Authorization",`Bearer ${token}`);
  const response=await fetch(`${API_BASE}${path}`,{...options,headers});
  const payload=await response.json().catch(()=>({error:"invalid_server_response"}));
  if(!response.ok) throw new Error(payload.error??`http_${response.status}`);
  return payload as T;
}
export async function signIn(username:string,password:string):Promise<{accessToken:string;user:SessionUser}>{
  return api("/api/auth/login",{method:"POST",body:JSON.stringify({username,password})});
}

export function formatMinor(amountMinor:number,currencyCode:string,locale:"ar"|"en"):string{
  try{
    const digits=new Intl.NumberFormat(locale,{style:"currency",currency:currencyCode}).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat(locale,{style:"currency",currency:currencyCode,minimumFractionDigits:digits,maximumFractionDigits:digits}).format(amountMinor/10**digits);
  }catch{return `${amountMinor} ${currencyCode}`;}
}
