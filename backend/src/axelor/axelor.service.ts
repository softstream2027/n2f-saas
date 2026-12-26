import { Injectable, Logger } from "@nestjs/common";
import axios, { AxiosInstance } from "axios";
import { cfg } from "../config";
import { shiroHashPassword } from "../core/shiro-hash";
import { generateTempPassword } from "../core/password";
import { AxelorSession } from "./axelor-session";

type Json = Record<string, any>;

const M = {
  partner: "com.axelor.apps.base.db.Partner",
  company: "com.axelor.apps.base.db.Company",
  currency: "com.axelor.apps.base.db.Currency",
  localization: "com.axelor.apps.base.db.Localization",
  user: "com.axelor.auth.db.User",
  group: "com.axelor.auth.db.Group",
  printingSettings: "com.axelor.apps.base.db.PrintingSettings",
  sequence: "com.axelor.apps.base.db.Sequence",
  hrConfig: "com.axelor.apps.hr.db.HRConfig",
  employee: "com.axelor.apps.hr.db.Employee",
  employeeVehicle: "com.axelor.apps.hr.db.EmployeeVehicle",
  emailAddress: "com.axelor.message.db.EmailAddress",
  accountConfig: "com.axelor.apps.account.db.AccountConfig",
  account: "com.axelor.apps.account.db.Account",
  product: "com.axelor.apps.base.db.Product",
  productFamily: "com.axelor.apps.base.db.ProductFamily",
  accountManagement: "com.axelor.apps.account.db.AccountManagement",
  tax: "com.axelor.apps.account.db.Tax",
  journal: "com.axelor.apps.account.db.Journal",
  accountType: "com.axelor.apps.account.db.AccountType",
  bankDetails: "com.axelor.apps.base.db.BankDetails",
  bank: "com.axelor.apps.base.db.Bank",
  bankAddress: "com.axelor.apps.base.db.BankAddress",
};

// Configuration comptable figée (valeurs relevées dans l'interface N2F)
const ACCOUNTING_IMPORT_ACTION = "action-account-config-group-import-account-config";
const ACCOUNTING_TEMPLATE_ID = 1; // « France - Plan Comptable Général »
const ACCOUNTING_TEMPLATE_FIELD = "accountingConfigTemplate";
const ACCOUNTING_GENERATE_FISCAL_YEAR = "Y"; // valeur envoyée par l'interface (case « Générer une année fiscale »)
const ACCOUNTING_PERIOD_DURATION = "month"; // « Un mois »
const ACCOUNTING_ACTION_TIMEOUT_MS = 300_000; // 5 min
const EMPLOYEE_ACCOUNT_CODE = "421000";
const EMPLOYEE_ACCOUNT_NAME = "Personnel - Rémunérations dues";

@Injectable()
export class AxelorService {
  private readonly log = new Logger(AxelorService.name);

  // Appels internes en HTTP (http://app:8080) : pas d'agent HTTPS nécessaire.
  private readonly http: AxiosInstance = axios.create({
    baseURL: cfg.axelor.baseUrl.replace(/\/$/, ""),
    timeout: 30_000,
    maxRedirects: 0,
    validateStatus: () => true,
  });

  // Connexion par session (cookies + CSRF) : ne nécessite pas l'authentification Basic "directe".
  private readonly session = new AxelorSession(this.http, cfg.axelor.username, cfg.axelor.password);

  private async call(method: "GET" | "POST" | "PUT", url: string, data?: Json): Promise<Json[]> {
    const res = await this.session.request({ method, url, data });

    if (res.status >= 400 || res.data?.status !== 0) {
      const detail = res.data?.data?.message ?? res.data?.data?.title ?? "";
      throw new Error(`N2F ${method} ${url} : HTTP ${res.status} ${String(detail).slice(0, 300)}`);
    }
    return res.data.data ?? [];
  }

  private async findId(model: string, field: string, value: string): Promise<number | null> {
    const rows = await this.call("POST", `/ws/rest/${model}/search`, {
      offset: 0,
      limit: 1,
      fields: ["id"],
      data: { operator: "and", criteria: [{ fieldName: field, operator: "=", value }] },
    });
    return rows[0]?.id ?? null;
  }

  private async findIdWhere(
    model: string,
    criteria: { fieldName: string; operator: string; value: any }[],
  ): Promise<number | null> {
    const rows = await this.call("POST", `/ws/rest/${model}/search`, {
      offset: 0,
      limit: 1,
      fields: ["id"],
      data: { operator: "and", criteria },
    });
    return rows[0]?.id ?? null;
  }

  private async create(model: string, data: Json): Promise<number> {
    const rows = await this.call("PUT", `/ws/rest/${model}`, { data });
    const id = rows[0]?.id;
    if (!id) throw new Error(`Création N2F échouée pour ${model}`);
    this.log.log(`${model} créé (id=${id})`);
    return id;
  }

  async userExists(login: string) {
    return (await this.findId(M.user, "code", login)) !== null;
  }

  async userEmailExists(email: string) {
    return (await this.findId(M.user, "email", email)) !== null;
  }

  async findUser(login: string): Promise<{ id: number; activeCompanyId: number | null; employeeId: number | null; partnerId: number | null } | null> {
    const rows = await this.call("POST", `/ws/rest/${M.user}/search`, {
      offset: 0,
      limit: 1,
      fields: ["id", "activeCompany", "employee", "partner"],
      data: { operator: "and", criteria: [{ fieldName: "code", operator: "=", value: login }] },
    });
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      activeCompanyId: r.activeCompany?.id ?? r["activeCompany.id"] ?? null,
      employeeId: r.employee?.id ?? r["employee.id"] ?? null,
      partnerId: r.partner?.id ?? r["partner.id"] ?? null,
    };
  }

  async findUserWithExpiry(
    login: string,
  ): Promise<{ id: number; activeCompanyId: number | null; activateOn?: string | null; expiresOn?: string | null } | null> {
    const rows = await this.call("POST", `/ws/rest/${M.user}/search`, {
      offset: 0,
      limit: 1,
      fields: ["id", "activeCompany", "activateOn", "expiresOn"],
      data: { operator: "and", criteria: [{ fieldName: "code", operator: "=", value: login }] },
    });
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      activeCompanyId: r.activeCompany?.id ?? r["activeCompany.id"] ?? null,
      activateOn: r.activateOn ?? r["activateOn"] ?? null,
      expiresOn: r.expiresOn ?? r["expiresOn"] ?? null,
    };
  }

  findCompanyId(code: string) {
    return this.findId(M.company, "code", code);
  }

  async findCompanyByCode(code: string): Promise<{ id: number; name: string; country?: string } | null> {
    const companyId = await this.findId(M.company, "code", code);
    if (!companyId) return null;
    const [company] = await this.call("GET", `/ws/rest/${M.company}/${companyId}`);
    if (!company) return null;
    const country =
      company.country ??
      company.mainAddress?.country ??
      company["mainAddress.country"] ??
      company.partner?.country ??
      company["partner.country"] ??
      undefined;
    return { id: company.id, name: company.name, country };
  }

  async findCompanyByTaxId(taxId: string): Promise<{ id: number; name: string; country?: string } | null> {
    return this.findCompanyByCode(taxId);
  }

  async findCompanyByCodeOrName(code: string, name: string) {
    const byCode = await this.findId(M.company, "code", code);
    if (byCode) return byCode;
    return this.findId(M.company, "name", name);
  }

  async findCompanyByCodeOrNameOrTaxId(code: string, name: string, taxId?: string) {
    const byCode = await this.findCompanyByCodeOnly(code);
    if (byCode) return byCode;
    if (taxId) return this.findCompanyByCodeOnly(taxId);
    return null;
  }

  async findCompanyByCodeOnly(code: string) {
    return this.findId(M.company, "code", code);
  }

  async printingSettingsId(name: string) {
    const id = await this.findId(M.printingSettings, "name", name);
    if (!id) throw new Error(`Paramètres d'impression "${name}" introuvables dans N2F`);
    return id;
  }

  findExpenseSequenceId(companyId: number) {
    return this.findIdWhere(M.sequence, [
      { fieldName: "company.id", operator: "=", value: companyId },
      { fieldName: "codeSelect", operator: "=", value: "expense" },
    ]);
  }

  createExpenseSequence(input: { companyId: number; name: string; prefix: string; padding: number }) {
    return this.create(M.sequence, {
      name: input.name,
      codeSelect: "expense",
      company: { id: input.companyId },
      prefixe: input.prefix,
      padding: input.padding,
      toBeAdded: 1,
      yearlyResetOk: true,
      monthlyResetOk: false,
      prefixGroovyOk: false,
      suffixGroovyOk: false,
      sequenceTypeSelect: "NUMBERS",
      sequenceLettersTypeSelect: "UPPERCASE",
    });
  }

  findHrConfigId(companyId: number) {
    return this.findIdWhere(M.hrConfig, [{ fieldName: "company.id", operator: "=", value: companyId }]);
  }

  createHrConfig(input: {
    companyId: number;
    sequenceId: number;
    expenseReportTemplateId?: number;
    annualReportTemplateId?: number;
    kilometricExpenseProduct?: number;
  }) {
    const data: Json = {
      company: { id: input.companyId },
      expenseSequence: { id: input.sequenceId },
    };
    if (input.expenseReportTemplateId) data.expenseReportPrintTemplate = { id: input.expenseReportTemplateId };
    if (input.annualReportTemplateId) data.employeeAnnualReportPrintTemplate = { id: input.annualReportTemplateId };
    if (input.kilometricExpenseProduct) data.kilometricExpenseProduct = { id: input.kilometricExpenseProduct };
    return this.create(M.hrConfig, data);
  }

  createUserPartner(input: { name: string; emailAddressId: number; companyId?: number }) {
    const data: Json = {
      name: input.name,
      partnerTypeSelect: 2,
      isContact: false,
      emailAddress: { id: input.emailAddressId },
    };
    if (input.companyId) data.companySet = [{ id: input.companyId }];
    return this.create(M.partner, data);
  }

  // ---------------------------------------------------------------------------
  // Comptabilité d'une société
  // ---------------------------------------------------------------------------

  async findAccountingConfigId(companyId: number): Promise<number | null> {
    return this.findIdWhere(M.accountConfig, [{ fieldName: "company.id", operator: "=", value: companyId }]);
  }

  /** Crée la fiche AccountConfig (coquille vide) si elle n'existe pas. */
  async ensureAccountConfig(companyId: number): Promise<number> {
    const existing = await this.findAccountingConfigId(companyId);
    if (existing) return existing;
    return this.create(M.accountConfig, { company: { id: companyId } });
  }

  /** Vrai si le plan comptable est importé en entier : on teste la présence du compte salarié (421000). */
  async hasChartOfAccounts(companyId: number): Promise<boolean> {
    const byCompany = { fieldName: "company.id", operator: "=", value: companyId };
    const id =
      (await this.findIdWhere(M.account, [byCompany, { fieldName: "code", operator: "=", value: EMPLOYEE_ACCOUNT_CODE }])) ??
      (await this.findIdWhere(M.account, [byCompany, { fieldName: "name", operator: "=", value: EMPLOYEE_ACCOUNT_NAME }]));
    return id !== null;
  }

  /** Exécute une action serveur N2F (bouton de formulaire). /ws/action répond 200 même en cas d'erreur métier. */
  private async runAction(model: string, action: string, context: Json): Promise<Json[]> {
    const res = await this.session.request({
      method: "POST",
      url: "/ws/action",
      data: { model, action, data: { context } },
      timeout: ACCOUNTING_ACTION_TIMEOUT_MS, // l'import du plan comptable dépasse 30 s
    });
    if (res.status >= 400 || res.data?.status !== 0) {
      const detail = res.data?.data?.message ?? res.data?.data?.title ?? "";
      throw new Error(`N2F action ${action} : HTTP ${res.status} ${String(detail).slice(0, 300)}`);
    }
    const items: Json[] = Array.isArray(res.data?.data) ? res.data.data : [];
    for (const item of items) {
      if (item?.error) {
        const e = item.error;
        const msg = typeof e === "string" ? e : (e.message ?? e.title ?? JSON.stringify(e));
        throw new Error(`N2F action ${action} : ${String(msg).slice(0, 400)}`);
      }
      if (item?.alert) {
        throw new Error(`N2F action ${action} demande une confirmation : ${String(item.alert).slice(0, 300)}`);
      }
    }
    return items;
  }

  /**
   * Équivalent du bouton « Importer/Générer les configurations comptables » (formulaire AccountConfig) :
   * 1. enregistre sur l'AccountConfig le modèle, la génération d'exercice, les dates et la durée des périodes
   *    (POST /ws/rest/...AccountConfig, comme le fait l'interface avant l'action) ;
   * 2. exécute l'action du bouton, qui importe le plan comptable et génère exercice fiscal + périodes.
   */
  async importAccountingConfiguration(companyId: number): Promise<void> {
    const configId = await this.ensureAccountConfig(companyId);

    const year = new Date().getFullYear();
    const values: Json = {
      generateFiscalYear: ACCOUNTING_GENERATE_FISCAL_YEAR,
      fiscalYearFromDate: `${year}-01-01`,
      fiscalYearToDate: `${year}-12-31`,
      accountingPeriodDuration: ACCOUNTING_PERIOD_DURATION,
    };
    values[ACCOUNTING_TEMPLATE_FIELD] = { id: ACCOUNTING_TEMPLATE_ID };
    // Les champs « $... » du formulaire sont transitoires : envoyés aussi avec le préfixe $ dans le contexte de l'action.
    const transient: Json = {};
    for (const [k, v] of Object.entries(values)) transient[`$${k}`] = v;

    const [current] = await this.call("GET", `/ws/rest/${M.accountConfig}/${configId}`);
    if (!current) throw new Error(`AccountConfig ${configId} introuvable`);
    await this.call("POST", `/ws/rest/${M.accountConfig}/${configId}`, {
      data: { id: configId, version: current.version, ...values },
    });

    // L'action est une chaîne : une étape peut répondre { save: true, pending: "action[1]" }, ce qui signifie
    // « enregistre le formulaire, puis relance l'action indiquée ». L'enregistrement est déjà fait via REST ;
    // on relance donc chaque étape en attente avec la version à jour, jusqu'à la fin de la chaîne.
    const trace: Json[] = [];
    let action: string | undefined = ACCOUNTING_IMPORT_ACTION;
    for (let step = 0; action && step < 10; step++) {
      const [fresh] = await this.call("GET", `/ws/rest/${M.accountConfig}/${configId}`);
      const items = await this.runAction(M.accountConfig, action, {
        _model: M.accountConfig,
        id: configId,
        version: fresh?.version ?? current.version,
        company: { id: companyId },
        ...values,
        ...transient,
      });
      trace.push({ action, items });
      const next = items.find((it) => typeof it?.pending === "string")?.pending as string | undefined;
      action = next && next !== action ? next : undefined;
    }
    this.log.log(
      `Action ${ACCOUNTING_IMPORT_ACTION} exécutée pour la société ${companyId} : ${JSON.stringify(trace).slice(0, 800)}`,
    );
  }

  /** Renseigne AccountConfig.employeeAccount (requis pour créer une fiche Employé). */
  async ensureEmployeeAccount(companyId: number): Promise<void> {
    const configId = await this.findAccountingConfigId(companyId);
    if (!configId) throw new Error(`AccountConfig introuvable pour la société ${companyId}`);

    const [current] = await this.call("GET", `/ws/rest/${M.accountConfig}/${configId}`);
    if (current?.employeeAccount?.id) return;

    const byCompany = { fieldName: "company.id", operator: "=", value: companyId };
    const accountId =
      (await this.findIdWhere(M.account, [byCompany, { fieldName: "code", operator: "=", value: EMPLOYEE_ACCOUNT_CODE }])) ??
      (await this.findIdWhere(M.account, [byCompany, { fieldName: "name", operator: "=", value: EMPLOYEE_ACCOUNT_NAME }]));
    if (!accountId) {
      throw new Error(
        `Compte salarié "${EMPLOYEE_ACCOUNT_CODE}" introuvable pour la société ${companyId} (plan comptable non importé ?)`,
      );
    }

    await this.call("POST", `/ws/rest/${M.accountConfig}/${configId}`, {
      data: { id: configId, version: current.version, employeeAccount: { id: accountId } },
    });
    this.log.log(`Compte salarié ${EMPLOYEE_ACCOUNT_CODE} (id=${accountId}) défini pour la société ${companyId}`);
  }

  /** Comptabilité complète d'une société, idempotente : config, plan comptable + exercice, compte salarié. */
  async setupAccounting(companyId: number): Promise<void> {
    await this.ensureAccountConfig(companyId);
    if (!(await this.hasChartOfAccounts(companyId))) {
      await this.importAccountingConfiguration(companyId);
      if (!(await this.hasChartOfAccounts(companyId))) {
        throw new Error(`Import comptable exécuté mais aucun compte trouvé pour la société ${companyId}.`);
      }
    }
    await this.ensureEmployeeAccount(companyId);
  }

  async companyNameExists(name: string) {
    return (await this.findId(M.company, "name", name)) !== null;
  }

  async currencyId(codeISO: string) {
    const id = await this.findId(M.currency, "codeISO", codeISO);
    if (!id) throw new Error(`Devise ${codeISO} introuvable dans N2F`);
    return id;
  }

  /**
   * Recherche sans tenir compte de la casse ni de "_" / "-". Une localisation absente ne doit pas bloquer
   * la création d'un compte : on se replie alors sur le français.
   */
  async localizationId(code: string): Promise<number> {
    const rows = await this.call("POST", `/ws/rest/${M.localization}/search`, {
      offset: 0,
      limit: 500,
      fields: ["id", "code"],
    });
    const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/_/g, "-");
    const find = (wanted: string) => rows.find((row) => normalize(row.code) === normalize(wanted))?.id;

    const id = find(code);
    if (id) return id;

    const visible = rows.map((row) => row.code).join(", ") || "aucune";
    const fallback = find("fr-fr");
    if (!fallback) {
      throw new Error(`Localisation "${code}" introuvable dans N2F. Codes visibles par le compte de service : ${visible}`);
    }
    this.log.warn(`Localisation "${code}" introuvable, "fr-fr" utilisée. Codes visibles : ${visible}`);
    return fallback;
  }

  async productId(code: string) {
    const id = await this.findId(M.product, "code", code);
    if (!id) throw new Error(`Produit N2F "${code}" introuvable`);
    return id;
  }

  async groupId(code: string) {
    const id = await this.findId(M.group, "code", code);
    if (!id) throw new Error(`Groupe N2F "${code}" introuvable`);
    return id;
  }

  createPartner(input: { name: string; taxId: string; companyId?: number }) {
    const data: Json = {
      name: input.name,
      partnerTypeSelect: 1,
      isContact: false,
      taxNbr: input.taxId,
    };
    if (input.companyId) data.companySet = [{ id: input.companyId }];
    return this.create(M.partner, data);
  }

  async getPartner(partnerId: number): Promise<{ companySet?: Array<{ id?: number }> } | null> {
    const [partner] = await this.call("GET", `/ws/rest/${M.partner}/${partnerId}`);
    return partner ?? null;
  }

  async updatePartnerCompanySet(partnerId: number, companyId: number) {
    const [current] = await this.call("GET", `/ws/rest/${M.partner}/${partnerId}`);
    if (!current) throw new Error(`Tiers N2F ${partnerId} introuvable`);
    const companySet = Array.isArray(current.companySet)
      ? current.companySet.map((item: any) => ({ id: item?.id }))
      : [];
    if (!companySet.some((item: any) => item.id === companyId)) {
      companySet.push({ id: companyId });
    }

    try {
      await this.call("POST", `/ws/rest/${M.partner}/${partnerId}`, {
        data: { id: partnerId, version: current.version, companySet },
      });
    } catch (error: any) {
      const bodyMessage =
        error?.response?.data?.data?.message ??
        error?.response?.data?.message ??
        error?.response?.data?.title ??
        error?.message ??
        String(error);
      if (/informations comptables|accounting/i.test(bodyMessage)) {
        this.log.warn(`companySet non appliqué pour Partner ${partnerId} / Company ${companyId}: ${bodyMessage}`);
        return;
      }
      throw error;
    }
  }

  createCompany(input: {
    name: string;
    code: string;
    partnerId: number;
    currencyId: number;
    printingSettingsId: number;
    localizationId: number;
  }) {
    return this.create(M.company, {
      name: input.name,
      code: input.code,
      partner: { id: input.partnerId },
      currency: { id: input.currencyId },
      printingSettings: { id: input.printingSettingsId },
      localization: { id: input.localizationId },
    });
  }

  // Fiche employé (RH) avec son contact
  createEmployee(input: {
    name: string;
    email: string;
    companyId: number;
    contactPartnerId: number;
    hrManager?: boolean; // responsable RH (création d'une nouvelle société)
    managerUserId?: number; // responsable hiérarchique (rattachement à une société existante)
  }) {
    const data: Json = {
      name: input.name,
      contactEmail: input.email,
      contactPartner: { id: input.contactPartnerId },
      mainEmploymentHistory: { company: { id: input.companyId } },
    };
    if (input.hrManager) data.hrManager = true;
    if (input.managerUserId) data.managerUser = { id: input.managerUserId };
    return this.create(M.employee, data);
  }

  // Véhicule de l'employé (barème kilométrique)
  findEmployeeVehicleId(employeeId: number) {
    return this.findIdWhere(M.employeeVehicle, [{ fieldName: "employee.id", operator: "=", value: employeeId }]);
  }

  createEmployeeVehicle(input: { employeeId: number; kilometricAllowParamId: number; startDate?: string }) {
    const data: Json = {
      employee: { id: input.employeeId },
      kilometricAllowParam: { id: input.kilometricAllowParamId },
    };
    if (input.startDate) data.startDate = input.startDate;
    return this.create(M.employeeVehicle, data);
  }

  /** Responsable d'une société : utilisateur actif de la société avec isBpmAdministrator = true. */
  async findCompanyManagerUserId(companyId: number): Promise<number | null> {
    return this.findIdWhere(M.user, [
      { fieldName: "activeCompany.id", operator: "=", value: companyId },
      { fieldName: "isBpmAdministrator", operator: "=", value: true },
      { fieldName: "blocked", operator: "=", value: false },
    ]);
  }

  // Création de l'utilisateur SANS e-mail N2F : le modèle d'e-mail relit transientPassword
  // depuis la base (champ jamais enregistré) et ne peut donc pas contenir le mot de passe.
  // L'e-mail d'accès est envoyé par le backend (MailService) avec plainPassword.
  async createUser(input: {
    login: string;
    name: string;
    email: string;
    companyId: number;
    groupId: number;
    partnerId: number;
    employeeId?: number;
    isBpmAdministrator?: boolean;
    activateOn: string;
    expiresOn: string;
    plainPassword?: string;
    language: string;
    localizationId: number;
  }): Promise<{ userId: number; plainPassword: string }> {
    const plainPassword = input.plainPassword ?? generateTempPassword(16);
    const hashedPassword = shiroHashPassword(plainPassword);

    const data: Json = {
      code: input.login,
      name: input.name,
      email: input.email,
      language: input.language,
      localization: { id: input.localizationId },
      group: { id: input.groupId },
      activeCompany: { id: input.companyId },
      companySet: [{ id: input.companyId }],
      blocked: false,
      statusSelect: 1,
      stepStatusSelect: 5, // utilisateur "activé et terminé"
      partner: { id: input.partnerId },
      activateOn: input.activateOn,
      expiresOn: input.expiresOn,
      password: hashedPassword,
      transientPassword: plainPassword,
      sendEmailUponPasswordChange: false, // aucun e-mail N2F : envoi par le backend
      change: true,
      forcePasswordChange: true,
    };

    if (input.employeeId) {
      data.employee = { id: input.employeeId };
    }
    if (input.isBpmAdministrator) {
      data.isBpmAdministrator = true;
    }

    const rows = await this.call("PUT", `/ws/rest/${M.user}`, { data });
    const userId = rows[0]?.id;
    if (!userId) throw new Error(`Création N2F échouée pour ${M.user}`);

    this.log.log(`${M.user} créé (id=${userId})`);
    return { userId, plainPassword };
  }

  // Lier l'employé à l'utilisateur après création
  async setUserEmployee(userId: number, employeeId: number) {
    const [current] = await this.call("GET", `/ws/rest/${M.user}/${userId}`);
    if (!current) throw new Error(`Utilisateur N2F ${userId} introuvable`);
    await this.call("POST", `/ws/rest/${M.user}/${userId}`, {
      data: { id: userId, version: current.version, employee: { id: employeeId } },
    });
  }

  async setUserAccess(userId: number, patch: { blocked?: boolean; activateOn?: string; expiresOn?: string }) {
    const [current] = await this.call("GET", `/ws/rest/${M.user}/${userId}`);
    if (!current) throw new Error(`Utilisateur N2F ${userId} introuvable`);
    const data: Json = { id: userId, version: current.version };
    if (patch.blocked !== undefined) data.blocked = patch.blocked;
    if (patch.activateOn !== undefined) data.activateOn = patch.activateOn;
    if (patch.expiresOn !== undefined) data.expiresOn = patch.expiresOn;
    await this.call("POST", `/ws/rest/${M.user}/${userId}`, { data });
  }

  async setUserBlocked(userId: number, blocked: boolean) {
    return this.setUserAccess(userId, { blocked });
  }

  createEmailAddress(address: string) {
    return this.create(M.emailAddress, { address });
  }

  /** Copie les configurations comptables des familles de produits depuis une société modèle vers une société cible. */
  async copyProductFamilyAccountManagement(companyId: number, templateCompanyCode = "AXE"): Promise<number> {
    const [targetCompany] = await this.call("GET", `/ws/rest/${M.company}/${companyId}`);
    if (!targetCompany) throw new Error(`Société cible ${companyId} introuvable`);

    let templateCompanyId = await this.findId(M.company, "code", templateCompanyCode);
    if (!templateCompanyId) {
      const [defaultTemplateCompany] = await this.call("GET", `/ws/rest/${M.company}/1`);
      if (!defaultTemplateCompany) {
        throw new Error(`Société modèle "${templateCompanyCode}" introuvable et société modèle par défaut id=1 inexistante dans N2F`);
      }
      templateCompanyId = 1;
      this.log.warn(`Société modèle "${templateCompanyCode}" introuvable : utilisation de la société id=1 par défaut`);
    }

    const families = await this.call("POST", `/ws/rest/${M.productFamily}/search`, {
      offset: 0,
      limit: 100,
      fields: ["id", "code", "name", "accountManagementList"],
      data: { operator: "and", criteria: [] },
    });

    let copied = 0;
    for (const family of families) {
      const familyId = family.id;

      const targetExistingId = await this.findIdWhere(M.accountManagement, [
        { fieldName: "company.id", operator: "=", value: companyId },
        { fieldName: "productFamily.id", operator: "=", value: familyId },
      ]);

      const sourceRows = await this.call("POST", `/ws/rest/${M.accountManagement}/search`, {
        offset: 0,
        limit: 1,
        fields: [
          "id", "version", "name", "company", "productFamily", "typeSelect", "chargeOnOriginalAccount",
          "purchaseAccount", "saleAccount", "purchFixedAssetsAccount",
          "purchaseTaxVatSystem1Account", "purchaseTaxVatSystem2Account",
          "saleTaxVatSystem1Account", "saleTaxVatSystem2Account",
          "purchFixedAssetsTaxVatSystem1Account", "purchFixedAssetsTaxVatSystem2Account",
          "purchaseTaxSet", "saleTaxSet", "cashAccount", "globalAccountingCashAccount",
          "vatPendingAccount", "purchVatRegulationAccount", "saleVatRegulationAccount",
          "yearEndBonusPurchaseAccount", "yearEndBonusSaleAccount", "analyticDistributionTemplate",
        ],
        data: {
          operator: "and",
          criteria: [
            { fieldName: "company.id", operator: "=", value: templateCompanyId },
            { fieldName: "productFamily.id", operator: "=", value: familyId },
          ],
        },
      });
      const source = sourceRows[0];
      if (!source) continue;

      const accountFields = [
        "purchaseAccount", "saleAccount", "purchFixedAssetsAccount",
        "purchaseTaxVatSystem1Account", "purchaseTaxVatSystem2Account",
        "saleTaxVatSystem1Account", "saleTaxVatSystem2Account",
        "purchFixedAssetsTaxVatSystem1Account", "purchFixedAssetsTaxVatSystem2Account",
        "cashAccount", "globalAccountingCashAccount", "vatPendingAccount",
        "purchVatRegulationAccount", "saleVatRegulationAccount",
        "yearEndBonusPurchaseAccount", "yearEndBonusSaleAccount",
      ];

      const data: Json = {
        name: targetCompany.name || family.name,
        company: { id: companyId },
        productFamily: { id: familyId },
        typeSelect: source.typeSelect ?? 1,
        chargeOnOriginalAccount: source.chargeOnOriginalAccount ?? false,
      };

      for (const field of accountFields) {
        const sourceAccount = source[field];
        if (!sourceAccount) continue;

        // La relation REST peut contenir seulement { id } : on charge alors Account.code.
        const sourceAccountCode = await this.getAccountCode(sourceAccount);
        if (!sourceAccountCode) continue;

        // Exemple source AXE : 625100_AXE -> recherche cible 625100 ou 625100_<code cible>.
        const targetAccountId = await this.findAccountIdByTemplateCode(
          companyId,
          sourceAccountCode,
          typeof targetCompany.code === "string" ? targetCompany.code : undefined,
        );
        if (targetAccountId) data[field] = { id: targetAccountId };
      }

      for (const field of ["purchaseTaxSet", "saleTaxSet"] as const) {
        const taxSet = Array.isArray(source[field]) ? source[field] : [];
        const mapped: Json[] = [];
        for (const tax of taxSet) {
          if (!tax?.code) continue;
          const taxId = await this.findId(M.tax, "code", tax.code);
          if (taxId) mapped.push({ id: taxId });
        }
        if (mapped.length) data[field] = mapped;
      }

      if (source.analyticDistributionTemplate?.id) {
        data.analyticDistributionTemplate = { id: source.analyticDistributionTemplate.id };
      }

      let accountManagementId: number;
      if (targetExistingId) {
        const [existing] = await this.call("GET", `/ws/rest/${M.accountManagement}/${targetExistingId}`);
        data.id = targetExistingId;
        data.version = existing?.version;
        await this.call("POST", `/ws/rest/${M.accountManagement}/${targetExistingId}`, { data });
        accountManagementId = targetExistingId;
        this.log.log(`AccountManagement réparé pour la famille ${familyId}, société ${companyId}`);
      } else {
        accountManagementId = await this.create(M.accountManagement, data);
      }

      const [freshFamily] = await this.call("GET", `/ws/rest/${M.productFamily}/${familyId}`);
      if (freshFamily) {
        const list = Array.isArray(freshFamily.accountManagementList)
          ? freshFamily.accountManagementList.map((item: any) => ({ id: item.id })).filter((item: Json) => item.id)
          : [];
        if (!list.some((item: Json) => item.id === accountManagementId)) {
          list.push({ id: accountManagementId });
          await this.call("POST", `/ws/rest/${M.productFamily}/${familyId}`, {
            data: { id: familyId, version: freshFamily.version, accountManagementList: list },
          });
        }
      }

      copied++;
    }

    this.log.log(`AccountManagement copié pour ${copied} famille(s) comptable(s) de la société ${companyId}`);
    return copied;
  }

  /** Lit le code d'un compte source lorsque REST ne fournit que sa relation { id }. */
  private async getAccountCode(account: any): Promise<string | null> {
    if (!account) return null;
    if (typeof account.code === "string" && account.code) return account.code;
    if (!account.id) return null;
    const [row] = await this.call("GET", `/ws/rest/${M.account}/${account.id}`);
    return typeof row?.code === "string" && row.code ? row.code : null;
  }

  /** Retrouve le compte cible à partir d'un code de compte modèle (625100_AXE -> 625100_<nouveauCode> ou 625100). */
  private async findAccountIdByTemplateCode(
    companyId: number,
    templateCode: string,
    targetCompanyCode?: string,
  ): Promise<number | null> {
    const baseCode = templateCode.includes("_") ? templateCode.split("_")[0] : templateCode;

    const candidates = [
      templateCode,
      targetCompanyCode ? `${baseCode}_${targetCompanyCode}` : null,
      baseCode,
    ].filter((code): code is string => Boolean(code));

    for (const code of candidates) {
      const exact = await this.findIdWhere(M.account, [
        { fieldName: "company.id", operator: "=", value: companyId },
        { fieldName: "code", operator: "=", value: code },
      ]);
      if (exact) return exact;
    }

    return this.findIdWhere(M.account, [
      { fieldName: "company.id", operator: "=", value: companyId },
      { fieldName: "code", operator: "like", value: `${baseCode}%` },
    ]);
  }

  /** Ajoute les types comptables de dette au journal demandé de la société. */
  async ensureJournalDebtAccountTypes(companyId: number, journalCode = "BNQ"): Promise<void> {
    const journalId = await this.findIdWhere(M.journal, [
      { fieldName: "company.id", operator: "=", value: companyId },
      { fieldName: "code", operator: "=", value: journalCode },
    ]);
    if (!journalId) throw new Error(`Journal ${journalCode} introuvable pour la société ${companyId}`);

    const [journal] = await this.call("GET", `/ws/rest/${M.journal}/${journalId}`);
    if (!journal) throw new Error(`Journal ${journalCode} ${journalId} introuvable`);

    const debtTypes = await this.call("POST", `/ws/rest/${M.accountType}/search`, {
      offset: 0,
      limit: 100,
      fields: ["id", "technicalTypeSelect"],
      data: {
        operator: "and",
        criteria: [{ fieldName: "technicalTypeSelect", operator: "=", value: "debt" }],
      },
    });
    if (!debtTypes.length) throw new Error("Aucun AccountType avec technicalTypeSelect=debt introuvable");

    const currentIds = new Set(
      (Array.isArray(journal.validAccountTypeSet) ? journal.validAccountTypeSet : [])
        .map((item: any) => item?.id)
        .filter((id: any) => typeof id === "number"),
    );

    const validAccountTypeSet = debtTypes
      .map((type) => ({ id: type.id }))
      .filter((type) => type.id);

    for (const type of validAccountTypeSet) {
      currentIds.add(type.id);
    }

    await this.call("POST", `/ws/rest/${M.journal}/${journalId}`, {
      data: {
        id: journalId,
        version: journal.version,
        validAccountTypeSet: Array.from(currentIds).map((id) => ({ id })),
      },
    });

    this.log.log(
      `Journal ${journalCode} ${journalId} : ${validAccountTypeSet.length} type(s) comptable(s) debt ajouté(s) pour la société ${companyId}`,
    );
  }

  /** Crée les informations bancaires minimales de la société si elles n'existent pas encore. */
  async ensureCompanyBankDetails(companyId: number, partnerId: number, companyName: string, companyCode: string): Promise<number> {
    const [company] = await this.call("GET", `/ws/rest/${M.company}/${companyId}`);
    if (!company) throw new Error(`Société ${companyId} introuvable`);

    let bankDetailsId = company.defaultBankDetails?.id ?? null;

    if (!bankDetailsId) {
      const existingId = await this.findIdWhere(M.bankDetails, [
        { fieldName: "partner.id", operator: "=", value: partnerId },
        { fieldName: "code", operator: "=", value: companyCode },
      ]);
      if (existingId) {
        bankDetailsId = existingId;
      } else {
        const bankId = await this.findId(M.bank, "code", "BBBBFRPPXXX");
        if (!bankId) throw new Error("Banque par défaut BBBBFRPPXXX introuvable dans N2F");

        const currencyId = await this.currencyId("CHF");
        const journalId = await this.findIdWhere(M.journal, [
          { fieldName: "company.id", operator: "=", value: companyId },
          { fieldName: "code", operator: "=", value: "BNQ" },
        ]);

        const bankAccountId = await this.findIdWhere(M.account, [
          { fieldName: "company.id", operator: "=", value: companyId },
          { fieldName: "code", operator: "like", value: "512100%" },
        ]);

        const data: Json = {
          code: companyCode,
          label: `RIB ${companyName}`,
          partner: { id: partnerId },
          company: { id: companyId },
          ownerName: companyName,
          bank: { id: bankId },
          currency: { id: currencyId },
          iban: "FR0000000000000000000000",
          bic: "BBBBFRPPXXX",
          bankCode: "00000",
          sortCode: "00000",
          accountNbr: "00000000000",
          bbanKey: "00",
          ibanBic: "FR0000000000000000000000 BBBBFRPPXXX",
          active: true,
          isDefault: true,
        };
        if (journalId) data.journal = { id: journalId };
        if (bankAccountId) data.bankAccount = { id: bankAccountId };

        bankDetailsId = await this.create(M.bankDetails, data);
      }
    }

    const bankDetailsList = Array.isArray(company.bankDetailsList)
      ? company.bankDetailsList.map((item: any) => ({ id: item?.id })).filter((item: any) => item.id)
      : [];

    if (!bankDetailsList.some((item: any) => item.id === bankDetailsId)) {
      bankDetailsList.push({ id: bankDetailsId });
    }

    await this.call("POST", `/ws/rest/${M.company}/${companyId}`, {
      data: {
        id: companyId,
        version: company.version,
        bankDetailsList,
        defaultBankDetails: { id: bankDetailsId },
      },
    });

    this.log.log(`RIB bancaire par défaut défini pour la société ${companyId} (BankDetails ${bankDetailsId})`);
    return bankDetailsId;
  }

  async setUserBpmAdministrator(userId: number, enabled = true): Promise<void> {
    const [current] = await this.call("GET", `/ws/rest/${M.user}/${userId}`);
    if (!current) throw new Error(`Utilisateur N2F ${userId} introuvable`);
    await this.call("POST", `/ws/rest/${M.user}/${userId}`, {
      data: { id: userId, version: current.version, isBpmAdministrator: enabled },
    });
  }
}