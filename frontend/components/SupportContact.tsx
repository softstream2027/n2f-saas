"use client";

import { useState } from "react";

export default function SupportContact() {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setSending(true);
    setSent(false);
    setError("");
    try {
      const res = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message);
      form.reset();
      setSent(true);
    } catch (err) {
      setError((err instanceof Error && err.message) || "L’envoi a échoué. Réessayez dans un instant.");
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="form support-form" onSubmit={submit}>
      <div className="grid">
        <div className="field">
          <label htmlFor="support-name">Nom / Prénom</label>
          <input id="support-name" name="name" required maxLength={100} autoComplete="name" />
        </div>
        <div className="field">
          <label htmlFor="support-email">E-mail professionnel</label>
          <input id="support-email" name="email" type="email" required maxLength={180} autoComplete="email" />
        </div>
        <div className="field full">
          <label htmlFor="support-subject">Sujet</label>
          <input id="support-subject" name="subject" required maxLength={150} />
        </div>
        <div className="field full">
          <label htmlFor="support-message">Message</label>
          <textarea id="support-message" name="message" required rows={5} maxLength={5000} />
        </div>
      </div>

      <input className="sr-only" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />

      {error && <p className="alert" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block btn-lg" disabled={sending}>
        {sending ? "Envoi en cours…" : "Envoyer"}
      </button>
      <p className="status-line found" role="status">
        {sent && "Votre message a été envoyé à notre support."}
      </p>
    </form>
  );
}
