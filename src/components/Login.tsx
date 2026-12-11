"use client";
import { useState } from "react";

export default function Login() {
  const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    const r = await fetch("/api/auth", { method: "POST", body: JSON.stringify({ password: pw }) });
    if (r.ok) location.reload(); else { setErr("Wrong password"); setBusy(false); }
  }
  return (
    <main className="min-h-screen grid place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-3">
        <h1 className="text-xl font-semibold">Amazon → eBay Draft</h1>
        <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2" />
        {err && <p className="text-sm text-red-600">{err}</p>}
        <button disabled={busy || !pw} className="w-full rounded-lg bg-zinc-900 text-white py-2 disabled:opacity-40">Sign in</button>
      </form>
    </main>
  );
}
