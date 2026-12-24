export type Plan = {
  id: string;
  label: string;
  price: string;
  period: string;
  audience: string;
  product: "enterprise" | "employee" | "individual";
  billing: "monthly" | "annual";
};

const envPrice = (name: string, fallback: string) =>
  process.env[name]?.trim() || fallback;

const CURRENCY = process.env.NEXT_PUBLIC_STRIPE_CURRENCY?.trim() || "CHF";

// ⚠ Les montants sont lus depuis .env et doivent correspondre aux Price configurés dans Stripe.
export const PLANS: Plan[] = [
  {
    id: "enterprise-monthly",
    label: "Entreprise — Mensuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_ENTERPRISE_MONTHLY", "20")} ${CURRENCY}`,
    period: "/ mois",
    audience: "Pour créer et administrer une société",
    product: "enterprise",
    billing: "monthly",
  },
  {
    id: "enterprise-annual",
    label: "Entreprise — Annuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_ENTERPRISE_ANNUAL", "220")} ${CURRENCY}`,
    period: "/ an",
    audience: "Pour créer et administrer une société",
    product: "enterprise",
    billing: "annual",
  },
  {
    id: "employee-monthly",
    label: "Employé — Mensuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_EMPLOYEE_MONTHLY", "9")} ${CURRENCY}`,
    period: "/ mois",
    audience: "Pour rejoindre une société existante",
    product: "employee",
    billing: "monthly",
  },
  {
    id: "employee-annual",
    label: "Employé — Annuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_EMPLOYEE_ANNUAL", "99")} ${CURRENCY}`,
    period: "/ an",
    audience: "Pour rejoindre une société existante",
    product: "employee",
    billing: "annual",
  },
  {
    id: "particulier-monthly",
    label: "Particulier — Mensuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_Particulier__MONTHLY", "20")} ${CURRENCY}`,
    period: "/ mois",
    audience: "Pour utiliser votre propre espace professionnel",
    product: "individual",
    billing: "monthly",
  },
  {
    id: "particulier-annual",
    label: "Particulier — Annuel",
    price: `${envPrice("NEXT_PUBLIC_PRICE_Particulier__ANNUAL", "220")} ${CURRENCY}`,
    period: "/ an",
    audience: "Pour utiliser votre propre espace professionnel",
    product: "individual",
    billing: "annual",
  },
];

export const INCLUDED = [
  "Saisie et validation des notes de frais",
  "Gestion des justificatifs et remboursements",
  "Suivi des frais professionnels par collaborateur",
  "Accès sécurisé pour votre équipe",
];

export const COUNTRIES: [string, string][] = [
  ["CH", "Suisse"], ["FR", "France"], ["BE", "Belgique"],["TN", "Tunisie"], 
  ["DE", "Allemagne"], ["NL", "Pays-Bas"], ["MA", "Maroc"], ["DZ", "Algérie"],
];

/** Événement navigateur : un bouton de la grille tarifaire présélectionne la formule dans le formulaire. */
export const PLAN_EVENT = "ALPHORA BUSINESS:select-plan";
