"use client";
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { createClient } from "@/lib/supabase-browser";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const [email,setEmail]=useState(""),[password,setPassword]=useState(""),[name,setName]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[showPassword,setShowPassword]=useState(false);
  async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError("");setNotice("");try{const supabase=createClient();const result=mode==="login"?await supabase.auth.signInWithPassword({email,password}):await supabase.auth.signUp({email,password,options:{data:{full_name:name},emailRedirectTo:`${window.location.origin}/auth/callback?next=/dashboard`}});if(result.error)throw result.error;if(mode==="signup"&&!result.data.session){setNotice("Check your email to confirm your account, then sign in.");}else window.location.assign("/dashboard");}catch(err){setError(err instanceof Error?err.message:"Authentication failed.");}finally{setBusy(false);}}
  return <form onSubmit={submit} className="auth-form">
    {mode==="signup"&&<label>Full name<input autoComplete="name" required value={name} onChange={e=>setName(e.target.value)} placeholder="Your name" /></label>}
    <label>Email<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" /></label>
    <label>Password<div className="password-field"><input type={showPassword?"text":"password"} autoComplete={mode==="login"?"current-password":"new-password"} minLength={8} required value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 8 characters"/><button type="button" className="password-toggle" onClick={()=>setShowPassword(value=>!value)} aria-label={showPassword?"Hide password":"Show password"} title={showPassword?"Hide password":"Show password"}>{showPassword?<EyeOff size={16}/>:<Eye size={16}/>}</button></div></label>
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-notice" role="status">{notice}</p>}
    <button className="primary auth-submit" disabled={busy}>{busy?"Please wait...":mode==="login"?"Sign in":"Create account"}</button>
  </form>;
}
