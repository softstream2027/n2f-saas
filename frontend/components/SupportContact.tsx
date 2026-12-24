"use client";

// Adresse du support : à définir dans .env.local (NEXT_PUBLIC_SUPPORT_EMAIL)
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@example.com";

export default function SupportContact() {
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const body = `${value("message")}\n\n${value("name")}\n${value("email")}`;
    window.location.href =
      `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(value("subject"))}&body=${encodeURIComponent(body)}`;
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
          <textarea id="support-message" name="message" required rows={5} maxLength={1500} />
        </div>
      </div>

      <button className="btn btn-primary btn-block btn-lg">Préparer l’e-mail</button>
      <p className="field-help">
        Votre messagerie s’ouvre avec le message prérempli. Vous pouvez aussi écrire directement à{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
      </p>
    </form>
  );
}
