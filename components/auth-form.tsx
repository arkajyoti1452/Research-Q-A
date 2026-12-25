"use client";
import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { createClient } from "@/lib/supabase-browser";

const PENDING_EMAIL_KEY = "researchiq.pending-signup-email";
const RESEND_SECONDS = 60;
const maskEmail = (value: string) => {
  const [local, domain] = value.split("@");
  if (!local || !domain) return value;
  return `${local.slice(0, Math.min(2, local.length))}${"*".repeat(Math.max(3, local.length - 2))}@${domain}`;
};

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState<string[]>(Array(6).fill(""));
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_SECONDS);
  const codeInputs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (mode === "login") {
      if (new URLSearchParams(window.location.search).get("error") === "verify") setError("Please verify your email address before accessing your ResearchIQ workspace.");
      return;
    }
    try {
      const pendingEmail = window.sessionStorage.getItem(PENDING_EMAIL_KEY);
      if (pendingEmail) {
        setEmail(pendingEmail);
        setVerifying(true);
      }
    } catch {}
  }, [mode]);

  useEffect(() => {
    if (!verifying || secondsLeft <= 0) return;
    const timer = window.setTimeout(() => setSecondsLeft((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [verifying, secondsLeft]);

  function friendlyError(message: string) {
    const lower = message.toLowerCase();
    if (lower.includes("email not confirmed")) return "Verify your email first. Open the code sent by ResearchIQ, then return here to sign in.";
    if (lower.includes("token") || lower.includes("otp") || lower.includes("expired")) return "That code is invalid or has expired. Request a new code and try again.";
    if (lower.includes("already registered") || lower.includes("already been registered")) return "We couldn't create an account with those details. Try signing in or use a different email address.";
    if (lower.includes("rate limit") || lower.includes("too many")) return "Too many requests. Please wait a little before trying again.";
    return message;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const supabase = createClient();
      if (mode === "login") {
        const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
        if (!data.user.email_confirmed_at) {
          await supabase.auth.signOut();
          throw new Error("Verify your email before signing in. Return to account creation to request a new code.");
        }
        window.location.assign("/dashboard");
        return;
      }

      if (!name.trim()) throw new Error("Enter your full name to create your account.");
      if (password !== confirmPassword) throw new Error("Your passwords do not match.");
      if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
        throw new Error("Use at least 8 characters, including an uppercase letter, a lowercase letter, and a number.");
      }
      const normalizedEmail = email.trim().toLowerCase();
      const { data, error: authError } = await supabase.auth.signUp({
        email: normalizedEmail,
        password,
        options: { data: { full_name: name.trim() } },
      });
      if (authError) throw authError;
      if (data.session && !data.user?.email_confirmed_at) {
        await supabase.auth.signOut();
        throw new Error("Email verification is not enabled for this Supabase project. Enable Confirm email in Supabase Authentication settings, then try again.");
      }
      if (data.user?.email_confirmed_at) {
        window.location.assign("/dashboard");
        return;
      }
      setPassword("");
      setConfirmPassword("");
      setEmail(normalizedEmail);
      setVerifying(true);
      setCode(Array(6).fill(""));
      setSecondsLeft(RESEND_SECONDS);
      window.sessionStorage.setItem(PENDING_EMAIL_KEY, normalizedEmail);
      setNotice("Your verification code is on its way. Check your inbox and spam folder.");
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : "Authentication failed."));
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(value = code.join("")) {
    if (value.length !== 6 || !/^\d{6}$/.test(value)) {
      setError("Enter all six digits from the email.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { data, error: authError } = await createClient().auth.verifyOtp({ email: email.trim().toLowerCase(), token: value, type: "email" });
      if (authError) throw authError;
      if (!data.user?.email_confirmed_at || !data.session) throw new Error("Email verification could not be completed. Request a new code and try again.");
      window.sessionStorage.removeItem(PENDING_EMAIL_KEY);
      window.location.assign("/dashboard");
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : "We couldn't verify that code."));
    } finally {
      setBusy(false);
    }
  }

  function updateDigit(index: number, raw: string) {
    const digit = raw.replace(/\D/g, "").slice(-1);
    const next = [...code];
    next[index] = digit;
    setCode(next);
    setError("");
    if (digit && index < 5) codeInputs.current[index + 1]?.focus();
    if (digit && index === 5 && next.every(Boolean)) void verifyOtp(next.join(""));
  }

  function pasteCode(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    const next = Array(6).fill("").map((_, index) => pasted[index] || "");
    setCode(next);
    setError("");
    codeInputs.current[Math.min(pasted.length, 5)]?.focus();
    if (pasted.length === 6) void verifyOtp(pasted);
  }

  async function resendOtp() {
    if (secondsLeft > 0 || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { error: authError } = await createClient().auth.resend({ type: "signup", email: email.trim().toLowerCase() });
      if (authError) throw authError;
      setCode(Array(6).fill(""));
      setSecondsLeft(RESEND_SECONDS);
      setNotice("A new verification code has been sent.");
      codeInputs.current[0]?.focus();
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : "We couldn't resend the code."));
    } finally {
      setBusy(false);
    }
  }

  if (verifying && mode === "signup") {
    return <section className="auth-form otp-form" aria-labelledby="verify-email-heading">
      <div className="otp-heading"><span className="otp-mark" aria-hidden="true">✉</span><h2 id="verify-email-heading">Verify your email</h2><p>Enter the six-digit code sent to <strong>{maskEmail(email)}</strong>.</p></div>
      <div className="otp-inputs" role="group" aria-label="Six-digit email verification code">
        {code.map((digit, index) => <input key={index} ref={(element) => { codeInputs.current[index] = element; }} aria-label={`Verification digit ${index + 1}`} inputMode="numeric" autoComplete={index === 0 ? "one-time-code" : "off"} pattern="[0-9]*" maxLength={1} value={digit} onChange={(event) => updateDigit(index, event.target.value)} onPaste={pasteCode} onKeyDown={(event) => { if (event.key === "Backspace" && !code[index] && index > 0) codeInputs.current[index - 1]?.focus(); if (event.key === "ArrowLeft" && index > 0) codeInputs.current[index - 1]?.focus(); if (event.key === "ArrowRight" && index < 5) codeInputs.current[index + 1]?.focus(); }} />)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}{notice && <p className="success-notice" role="status">{notice}</p>}
      <button type="button" className="primary auth-submit" disabled={busy || code.join("").length !== 6} onClick={() => void verifyOtp()}>{busy ? "Verifying..." : "Verify email"}</button>
      <p className="otp-resend">Didn&apos;t receive a code? <button type="button" disabled={busy || secondsLeft > 0} onClick={() => void resendOtp()}>{secondsLeft > 0 ? `Resend in 00:${String(secondsLeft).padStart(2, "0")}` : "Resend code"}</button></p>
      <div className="otp-secondary-actions"><button type="button" onClick={() => { setVerifying(false); setEmail(""); setError(""); setNotice(""); window.sessionStorage.removeItem(PENDING_EMAIL_KEY); }}>Change email</button><button type="button" onClick={() => { setVerifying(false); setError(""); setNotice(""); setCode(Array(6).fill("")); window.sessionStorage.removeItem(PENDING_EMAIL_KEY); }}>Back to registration</button></div>
    </section>;
  }

  return <form onSubmit={submit} className="auth-form">
    {mode === "signup" && <label>Full name<input autoComplete="name" required value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" /></label>}
    <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
    <label>Password<div className="password-field"><input type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === "signup" ? "8+ characters, upper/lowercase and number" : "Your password"} /><button type="button" className="password-toggle" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"} title={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
    {mode === "signup" && <label>Confirm password<input type={showPassword ? "text" : "password"} autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Enter your password again" /></label>}
    {error && <p className="error" role="alert">{error}</p>}{notice && <p className="success-notice" role="status">{notice}</p>}
    <button className="primary auth-submit" disabled={busy}>{busy ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}</button>
  </form>;
}
