"use client";

import { useEffect, useMemo, useState } from "react";
import { readJsonResponse, resolveApiBase } from "@/lib/api";
import { COUNTRIES, INCLUDED, PLAN_EVENT, PLANS } from "@/lib/plans";

const API = resolveApiBase();
const TRIAL_DAYS = 7;

type Mode = "new" | "join" | "individual";

type Lookup =
  | { state: "idle" }
  | { state: "loading" }
  | {
      state: "found";
      companyName: string;
      activateOn?: string;
      expiresOn?: string;
      hasActiveOffer: boolean;
      accountFound: boolean;
      renewalAvailable: boolean;
    }
  | { state: "notfound" }
  | { state: "error" };

const INITIAL = { companyName: "", taxId: "", country: "CH", email: "", name: "", plan: "enterprise-monthly", language: "fr" };
const LANGUAGES = [["fr", "Français"], ["de", "Deutsch"], ["it", "Italiano"], ["en", "English"]] as const;

/** Champs vides pour un type d'inscription. Le particulier a une société fixe, non affichée. */
function emptyForm(mode: Mode, plan: string): typeof INITIAL {
  return {
    ...INITIAL,
    plan,
    taxId: mode === "individual" ? "PRT_2027" : "",
    companyName: mode === "individual" ? "Particulier" : "",
  };
}

export default function SignupFlow() {
  const [form, setForm] = useState(INITIAL);
  const [mode, setMode] = useState<Mode>("new");
  const [renewalSelected, setRenewalSelected] = useState(false);
  const [trialSelected, setTrialSelected] = useState(false);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const selectedPlan = useMemo(() => PLANS.find((p) => p.id === form.plan) ?? PLANS[0], [form.plan]);
  const isJoin = mode === "join";
  const isIndividual = mode === "individual";
  const isRenewal = renewalSelected && (isJoin || isIndividual);
  // L'essai est réservé à un nouveau compte particulier.
  const isTrial = trialSelected && isIndividual && !renewalSelected;
  const looksLikeSiret = /^\d{14}$/.test(form.taxId.trim());
  const identifierLabel = form.country === "FR" || (isJoin && looksLikeSiret)
    ? "Code Société (Numéro SIRET)"
    : form.country === "CH"
      ? "Code Société (IDE)"
      : "Code Société";
  const visiblePlans = useMemo(() => {
    if (isJoin) return PLANS.filter((plan) => plan.product === "employee");
    if (isIndividual) return PLANS.filter((plan) => plan.product === "individual");
    return PLANS.filter((plan) => plan.product === "enterprise");
  }, [isJoin, isIndividual]);

  const set =
    (k: keyof typeof INITIAL) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((prev) => ({ ...prev, [k]: e.target.value }));

  // Une formule choisie dans la grille tarifaire est présélectionnée ici.
  useEffect(() => {
    const onSelect = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const plan = PLANS.find((p) => p.id === id);
      if (plan) {
        const next: Mode = plan.product === "employee" ? "join" : plan.product === "individual" ? "individual" : "new";
        setMode(next);
        resetFields();
        setForm(emptyForm(next, id));
      }
    };
    window.addEventListener(PLAN_EVENT, onSelect);
    return () => window.removeEventListener(PLAN_EVENT, onSelect);
  }, []);

  function resetFields() {
    setRenewalSelected(false);
    setTrialSelected(false);
    setAcceptedTerms(false);
    setError("");
    setLookup({ state: "idle" });
  }

  function changeMode(next: Mode) {
    setMode(next);
    resetFields();
    setForm((prev) => {
      const billing = PLANS.find((plan) => plan.id === prev.plan)?.billing ?? "monthly";
      const product = next === "new" ? "enterprise" : next === "join" ? "employee" : "individual";
      const matchingPlan = PLANS.find((plan) => plan.product === product && plan.billing === billing);
      const fallback = next === "new" ? "enterprise-monthly" : next === "join" ? "employee-monthly" : "particulier-monthly";
      return emptyForm(next, matchingPlan?.id ?? fallback);
    });
  }

  // Recherche la société et, si nécessaire, les dates de validité du compte existant.
  useEffect(() => {
    if ((!isJoin && !(isIndividual && renewalSelected)) || form.taxId.trim().length < 3 || (renewalSelected && !form.email.trim())) {
      setLookup({ state: "idle" });
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLookup({ state: "loading" });
      try {
        const params = new URLSearchParams({ taxId: form.taxId.trim() });
        if (form.email.trim()) params.set("login", form.email.trim().toLowerCase());
        const res = await fetch(`${API}/api/signup/company?${params.toString()}`, { signal: ctrl.signal });
        if (!res.ok) return setLookup({ state: "error" });
        const text = await res.text();
        const data = text
          ? (JSON.parse(text) as {
              companyName?: string;
              country?: string;
              activateOn?: string;
              expiresOn?: string;
              hasActiveOffer?: boolean;
              accountFound?: boolean;
              renewalAvailable?: boolean;
            })
          : null;
        if (!data?.companyName) return setLookup({ state: "notfound" });
        setForm((prev) => ({ ...prev, companyName: data.companyName ?? "", country: data.country ?? prev.country }));
        setLookup({
          state: "found",
          companyName: data.companyName,
          activateOn: data.activateOn,
          expiresOn: data.expiresOn,
          hasActiveOffer: Boolean(data.hasActiveOffer),
          accountFound: Boolean(data.accountFound),
          renewalAvailable: Boolean(data.renewalAvailable),
        });
      } catch (err: any) {
        if (err?.name !== "AbortError") setLookup({ state: "error" });
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [isJoin, isIndividual, renewalSelected, form.taxId, form.email]);

  const blockedByOffer = !isRenewal && lookup.state === "found" && lookup.hasActiveOffer;
  const renewalLookupReady = !isRenewal || (lookup.state === "found" && lookup.accountFound && lookup.renewalAvailable);
  const canSubmit = !loading && !blockedByOffer && (!isJoin || lookup.state === "found") && renewalLookupReady && acceptedTerms;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!acceptedTerms) {
      setError("Vous devez accepter les conditions générales avant de continuer.");
      return;
    }
    if (!canSubmit) return;
    setLoading(true);
    setError("");
    try {
      const path = isTrial ? "/trial" : isRenewal ? "/renew" : "";
      const payload = isTrial
        ? { email: form.email, name: form.name, country: form.country, language: form.language }
        : isRenewal
          ? { email: form.email, taxId: form.taxId, plan: form.plan }
          : { ...form, simpleUser: isJoin || isIndividual };
      const res = await fetch(`${API}/api/signup${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await readJsonResponse<{ tenantId?: string; checkoutUrl?: string; message?: string | string[] }>(res);
      if (!res.ok) {
        const msg = Array.isArray(data.message) ? data.message.join(" ") : data.message;
        throw new Error(msg ?? "L’inscription n’a pas pu aboutir. Vérifiez les informations saisies et réessayez.");
      }
      if (isTrial) {
        if (!data.tenantId) throw new Error("L’essai n’a pas pu être créé. Réessayez dans un instant.");
        window.location.href = `/success?tenantId=${encodeURIComponent(data.tenantId)}&trial=1`;
        return;
      }
      if (!data.checkoutUrl) throw new Error("La page de paiement n’a pas pu être ouverte. Réessayez dans un instant.");
      window.location.href = data.checkoutUrl;
    } catch (err: any) {
      setError(err.message ?? "Une erreur est survenue. Réessayez dans un instant.");
      setLoading(false);
    }
  }

  return (
    <div className="signup">
      <aside className="order" aria-label="Récapitulatif de votre commande">
        <h3>Votre commande</h3>
        <div className="order-line">
          <span>{isTrial ? "Essai gratuit" : `Formule ${selectedPlan.label}`}</span>
          <strong className="num">
            {isTrial ? <>Gratuit <small>{TRIAL_DAYS} jours</small></> : <>{selectedPlan.price} <small>{selectedPlan.period}</small></>}
          </strong>
        </div>
        <p className="muted">{isTrial ? "Pour tester l’application avec un compte particulier, sans paiement." : selectedPlan.audience}</p>
        <ul className="check-list">
          {INCLUDED.map((i) => <li key={i}>{i}</li>)}
        </ul>

        <h4>{isTrial ? "Après l’inscription" : "Après le paiement"}</h4>
        {isTrial ? (
          <ol className="steps">
            <li>Votre accès particulier est créé.</li>
            <li>Votre login et votre mot de passe temporaire arrivent par e-mail.</li>
            <li>L’accès s’arrête au bout de {TRIAL_DAYS} jours.</li>
          </ol>
        ) : isRenewal ? (
          <p className="muted">Votre compte existant est conservé et ses dates d’accès sont prolongées après confirmation du paiement.</p>
        ) : (
          <ol className="steps">
            {!isIndividual && <li>Votre société et votre comptabilité sont créées.</li>}
            <li>Votre accès utilisateur est configuré.</li>
            <li>Votre login et votre mot de passe temporaire arrivent par e-mail.</li>
          </ol>
        )}
      </aside>

      <form className="form" onSubmit={submit} noValidate={false}>
        <fieldset className="segmented">
          <legend className="sr-only">Type d’inscription</legend>
          <label className={!isJoin && !isIndividual ? "on" : ""}>
            <input type="radio" name="mode" checked={!isJoin && !isIndividual} onChange={() => changeMode("new")} />
            Nouvelle société
          </label>
          <label className={isJoin ? "on" : ""}>
            <input type="radio" name="mode" checked={isJoin} onChange={() => changeMode("join")} />
            Rejoindre une société
          </label>
          <label className={isIndividual ? "on" : ""}>
            <input type="radio" name="mode" checked={isIndividual} onChange={() => changeMode("individual")} />
            Particulier
          </label>
        </fieldset>

        {(isJoin || isIndividual) && <label className="checkbox-row renewal-toggle">
          <input
            type="checkbox"
            checked={renewalSelected}
            onChange={(e) => {
              setRenewalSelected(e.target.checked);
              setError("");
            }}
          />
          <span>{isIndividual ? "Renouveler mon compte existant" : "Renouveler l’accès existant à cette société"}</span>
        </label>}

        {!isIndividual && <fieldset className="group">
          <legend>1. Votre société</legend>

          {isJoin && (
            <p className="hint">
              Saisissez le {identifierLabel} : la société et le pays sont retrouvés automatiquement. Le responsable
              crée la société, les autres utilisateurs viennent s’y rattacher.
            </p>
          )}

          <div className="grid">
            <div className="field">
              <label htmlFor="taxId">{identifierLabel}</label>
              <input
                id="taxId"
                aria-label={identifierLabel}
                required
                minLength={3}
                maxLength={30}
                autoComplete="off"
                value={form.taxId}
                onChange={set("taxId")}
                readOnly={isIndividual}
                aria-describedby={isJoin ? "lookup-status" : undefined}
              />
            </div>

            <div className="field">
              <label htmlFor="country">Pays</label>
              <select id="country" value={form.country} onChange={set("country")} disabled={isJoin || isIndividual}>
                {COUNTRIES.map(([code, name]) => (
                  <option key={code} value={code}>{name}</option>
                ))}
              </select>
            </div>

            <div className="field full">
              <label htmlFor="companyName">Nom de la société</label>
              <input
                id="companyName"
                required={!isJoin}
                minLength={2}
                maxLength={150}
                autoComplete="organization"
                value={form.companyName}
                onChange={set("companyName")}
                readOnly={isJoin || isIndividual}
                placeholder={isJoin ? `Retrouvé grâce au ${identifierLabel}` : isIndividual ? "Société PRT_2027" : undefined}
              />
              {isJoin && (
                <p id="lookup-status" className={`status-line ${lookup.state}`} role="status" aria-live="polite">
                  {lookup.state === "loading" && "Recherche de la société…"}
                  {lookup.state === "found" && `Société trouvée : ${lookup.companyName}.`}
                  {lookup.state === "notfound" && `Aucune société ne correspond à cet identifiant (${identifierLabel}). Vérifiez la saisie.`}
                  {lookup.state === "error" && "La recherche est momentanément indisponible. Réessayez dans un instant."}
                </p>
              )}
            </div>
          </div>
        </fieldset>}

        <fieldset className="group">
          <legend>{isIndividual ? "1" : "2"}. Votre accès</legend>
          <div className="grid">
            <div className="field full">
              <label htmlFor="email">{isIndividual ? "E-mail" : "E-mail professionnel"}</label>
              <input
                id="email"
                required
                type="email"
                maxLength={180}
                autoComplete="email"
                value={form.email}
                onChange={set("email")}
              />
              <p className="field-help">Vos identifiants y seront envoyés.</p>
            </div>

            {!isRenewal && <div className="field full">
              <label htmlFor="name">Nom / Prénom</label>
              <input
                id="name"
                required
                minLength={2}
                maxLength={100}
                autoComplete="name"
                value={form.name}
                onChange={set("name")}
              />
              <p className="field-help">Ce nom sera affiché dans Axelor.</p>
            </div>}

            {!isRenewal && <div className="field full">
              <label htmlFor="language">Langue de l’application</label>
              <select id="language" value={form.language} onChange={set("language")}>
                {LANGUAGES.map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
            </div>}
          </div>
        </fieldset>

        {isRenewal && (
          <div className="hint" role="status" aria-live="polite">
            {lookup.state === "loading" && "Vérification du compte et de ses dates de validité…"}
            {lookup.state === "found" && lookup.accountFound && (
              <>
                <strong>Compte trouvé : {lookup.companyName}.</strong>
                <p>
                  Validité : {lookup.activateOn ? new Date(lookup.activateOn).toLocaleDateString("fr-FR") : "date de début non renseignée"}
                  {" — "}
                  {lookup.expiresOn ? new Date(lookup.expiresOn).toLocaleDateString("fr-FR") : "date de fin non renseignée"}.
                </p>
                {!lookup.renewalAvailable && <p>Ce compte ne peut pas être renouvelé depuis ce formulaire. Vérifiez la société et l’e-mail ou contactez le support.</p>}
              </>
            )}
            {lookup.state === "found" && !lookup.accountFound && "Aucun compte existant ne correspond à cette société et à cet e-mail."}
            {lookup.state === "notfound" && (isIndividual ? "Aucun compte trouvé. Vérifiez l’e-mail." : "La société n’a pas été trouvée. Vérifiez son code et l’e-mail du compte.")}
            {lookup.state === "error" && "La vérification est momentanément indisponible. Réessayez dans un instant."}
            {lookup.state === "idle" && (isIndividual
              ? "Saisissez l’e-mail de votre compte pour vérifier sa validité."
              : `Saisissez l’identifiant de la société (${identifierLabel}) et l’e-mail existant pour vérifier la validité du compte.`)}
          </div>
        )}

        <fieldset className="group">
          <legend>{isIndividual ? "2" : "3"}. Votre formule</legend>
          <div className="plan-options">
            {isIndividual && !renewalSelected && (
              <label className={`plan-option${isTrial ? " on" : ""}`}>
                <input type="radio" name="plan" value="trial" checked={isTrial} onChange={() => setTrialSelected(true)} />
                <span className="plan-name">Essai gratuit</span>
                <span className="plan-price num">Gratuit <small>{TRIAL_DAYS} jours</small></span>
                <span className="plan-aud">Un seul essai par adresse e-mail, sans carte bancaire.</span>
              </label>
            )}
            {visiblePlans.map((plan) => (
              <label key={plan.id} className={`plan-option${!isTrial && form.plan === plan.id ? " on" : ""}`}>
                <input
                  type="radio"
                  name="plan"
                  value={plan.id}
                  checked={!isTrial && form.plan === plan.id}
                  onChange={(e) => {
                    setTrialSelected(false);
                    set("plan")(e);
                  }}
                />
                <span className="plan-name">{plan.label}</span>
                <span className="plan-price num">{plan.price} <small>{plan.period}</small></span>
                <span className="plan-aud">{plan.audience}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {blockedByOffer && lookup.state === "found" && lookup.expiresOn && (
          <p className="alert" role="alert">
            Une offre est déjà active pour ce login jusqu’au{" "}
            {new Date(lookup.expiresOn).toLocaleDateString("fr-FR")}. Choisissez un autre login ou attendez son
            expiration.
          </p>
        )}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={acceptedTerms}
            onChange={(e) => {
              setAcceptedTerms(e.target.checked);
              if (e.target.checked) setError("");
            }}
          />
          <span>
            J’accepte les conditions générales d’utilisation et la politique de confidentialité.{" "}
            {isTrial
              ? `Je comprends que l’essai dure ${TRIAL_DAYS} jours et qu’aucun paiement n’est prélevé.`
              : "Je comprends que l’abonnement est souscrit pour le service de gestion des notes de frais et peut être résilié selon les modalités prévues dans le contrat."}
          </span>
        </label>

        {error && <p className="alert" role="alert">{error}</p>}

        <button className="btn btn-primary btn-block btn-lg" disabled={!canSubmit}>
          {isTrial
            ? loading ? "Création de l’essai…" : `Commencer l’essai de ${TRIAL_DAYS} jours`
            : loading ? "Ouverture du paiement…" : `Payer ${selectedPlan.price} ${selectedPlan.period}`}
        </button>
        {!isTrial && <p className="fineprint center">
          Vous serez redirigé vers la page de paiement sécurisée de Stripe.
        </p>}
      </form>
    </div>
  );
}