import "dotenv/config";

const required = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`Variable d'environnement manquante : ${key}`);
  return value;
};

export const cfg = {
  port: Number(process.env.PORT ?? 4000),
  frontendUrl: process.env.FRONTEND_URL ?? "http://localhost:3000",
  redisUrl: required("REDIS_URL"),
  secretKey: required("APP_SECRET_KEY"),
  stripe: {
    secretKey: required("STRIPE_SECRET_KEY"),
    webhookSecret: required("STRIPE_WEBHOOK_SECRET"),
    publicKey: required("NEXT_PUBLIC_STRIPE_PUBLIC_KEY"),
    priceIds: {
      "enterprise-monthly": required("STRIPE_PRICE_ENTERPRISE_MONTHLY"),
      "enterprise-annual": required("STRIPE_PRICE_ENTERPRISE_ANNUAL"),
      "employee-monthly": required("STRIPE_PRICE_EMPLOYEE_MONTHLY"),
      "employee-annual": required("STRIPE_PRICE_EMPLOYEE_ANNUAL"),
      "particulier-monthly": required("STRIPE_PRICE_Particulier_MONTHLY"),
      "particulier-annual": required("STRIPE_PRICE_Particulier_ANNUAL"),
    },
  },
  axelor: {
    baseUrl: required("AXELOR_BASE_URL"),
    username: required("AXELOR_USERNAME"),
    password: required("AXELOR_PASSWORD"),
    groupCode: process.env.AXELOR_CLIENT_GROUP_USER ?? "CLIENT_ADMIN",
    groupUser: process.env.AXELOR_CLIENT_GROUP_USER ?? "mobile.hr",
   groupManager: process.env.AXELOR_CLIENT_GROUP_MANAGER ?? "HRM",
  },
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM ?? "ALPHORA BUSINESS <no-reply@localhost>",
  },
};

export const PLAN_KEYS = [
  "enterprise-monthly",
  "enterprise-annual",
  "employee-monthly",
  "employee-annual",
  "particulier-monthly",
  "particulier-annual",
] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export const stripePlanId = (plan: string) => cfg.stripe.priceIds[plan as PlanKey];

// Devise de la société dans Axelor (≠ devise de facturation Stripe)
export const currencyForCountry = (country: string) =>
  ({ TN: "TND", CH: "CHF" } as Record<string, string>)[country] ?? "EUR";
