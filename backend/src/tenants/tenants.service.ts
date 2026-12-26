import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../core/prisma.service";
import { currencyForCountry } from "../config";
import { AxelorService } from "../axelor/axelor.service";
import { BillingService } from "../billing/billing.service";
import { RegisterDto, RegisterTrialDto, RenewSubscriptionDto } from "./tenants.dto";
import { ProvisioningService } from "../provisioning/provisioning.service";

const TRIAL_DAYS = 7;
/** Le préfixe "particulier-" fait suivre au worker le parcours particulier. Absent de PLAN_KEYS : jamais payable. */
const TRIAL_PLAN = "particulier-trial";

/** Message volontairement identique pour tous les conflits : on ne révèle pas quels comptes existent. */
const GENERIC_CONFLICT =
  "Impossible de créer l'inscription avec ces informations. Si vous avez déjà un compte, connectez-vous ou contactez le support.";

const RESERVED_LOGINS = new Set([
  "admin", "administrator", "root", "support", "system", "superuser", "user", "users", "test",
  "saas-provisioner", "guest", "anonymous", "demo",
]);

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

@Injectable()
export class TenantsService {
  private readonly log = new Logger(TenantsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly axelor: AxelorService,
    private readonly billing: BillingService,
    private readonly config: ConfigService,
    private readonly provisioning: ProvisioningService,
  ) {}

  /** Étape 1 : enregistre la demande locale et renvoie l'URL Stripe. */
  async resolveCompanyByTaxId(taxId: string, login?: string) {
    const normalized = taxId.trim();
    if (!normalized) return null;
    const company = await this.axelor.findCompanyByTaxId(normalized);
    if (!company) return null;

    const result: {
      companyName: string;
      country: string;
      activateOn?: string;
      expiresOn?: string;
      hasActiveOffer?: boolean;
      canProceed?: boolean;
      accountFound?: boolean;
      renewalAvailable?: boolean;
    } = {
      companyName: company.name,
      country: company.country ?? "CH",
    };

    if (login && login.trim()) {
      const user = await this.axelor.findUserWithExpiry(login.trim().toLowerCase());
      if (user && user.activeCompanyId === company.id) {
        result.accountFound = true;
        result.activateOn = user.activateOn ?? undefined;
        result.expiresOn = user.expiresOn ?? undefined;
        const tenant = await this.prisma.tenant.findUnique({
          where: { login: login.trim().toLowerCase() },
          select: { taxId: true, axelorUserId: true, status: true },
        });
        result.renewalAvailable = Boolean(
          tenant &&
          tenant.taxId === normalized &&
          tenant.axelorUserId &&
          !["PENDING_PAYMENT", "PROVISIONING"].includes(tenant.status),
        );
      }
      if (user?.activeCompanyId === company.id && user.expiresOn) {
        const expiresAt = new Date(user.expiresOn);
        const hasActiveOffer = !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() >= Date.now();
        result.hasActiveOffer = hasActiveOffer;
        result.canProceed = !hasActiveOffer;
      }
    }

    return result;
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    const login = email;
    const name = dto.name.trim();
    const isParticulier = dto.plan.startsWith("particulier-");
    const taxId = isParticulier ? "PRT_2027" : dto.taxId.trim();

    if (RESERVED_LOGINS.has(email.split("@")[0])) throw new ConflictException(GENERIC_CONFLICT);

    let companyName = dto.companyName?.trim() ?? "";
    let country = dto.country?.trim().toUpperCase() ?? "";

    if (isParticulier) {
      const individualCompany = await this.axelor.findCompanyByTaxId("PRT_2027");
      if (individualCompany) {
        companyName = individualCompany.name;
        country = individualCompany.country ?? "CH";
      } else {
        companyName = "Particulier PRT_2027";
        country = "CH";
      }
    }

    if (dto.simpleUser && !isParticulier) {
      const company = await this.resolveCompanyByTaxId(taxId, login);
      if (!company) {
        throw new BadRequestException("Aucun compte société n’a été trouvé pour ce Code Societe (CHE).");
      }
      if (company.hasActiveOffer && company.expiresOn) {
        throw new BadRequestException(
          `Une offre active existe déjà pour ce login jusqu'au ${new Date(company.expiresOn).toLocaleDateString("fr-FR")}.`,
        );
      }
      companyName = company.companyName;
      country = company.country;

      // Rattachement : la société doit déjà avoir un responsable (sinon il n'y aurait personne pour valider les notes de frais).
      try {
        const found = await this.axelor.findCompanyByTaxId(taxId);
        if (!found || !(await this.axelor.findCompanyManagerUserId(found.id))) {
          throw new BadRequestException(
            "Cette société n’a pas encore de responsable. Le responsable doit d’abord créer l’espace de la société.",
          );
        }
      } catch (e) {
        if (e instanceof BadRequestException) throw e;
        this.log.error(`Vérification du responsable impossible : ${(e as Error).message}`);
        throw new ServiceUnavailableException("Service momentanément indisponible, réessayez dans un instant.");
      }
    }

    // Purge des demandes ABANDONNÉES depuis plus de 24 h (jamais une demande récente : elle peut être en cours de paiement).
    await this.prisma.tenant.deleteMany({
      where: {
        status: "PENDING_PAYMENT",
        stripeSubscriptionId: null,
        createdAt: { lt: new Date(Date.now() - 24 * 3600 * 1000) },
      },
    });

    // Une demande précédente jamais payée ne doit pas bloquer un nouvel essai d'inscription.
    await this.discardUnpaid(email);

    // 1. Conflit local : même login (toujours), ou même e-mail avec un abonnement encore en vie.
    const clash = await this.prisma.tenant.findFirst({
      where: {
        OR: [{ login }, { email, status: { notIn: ["CANCELLED", "FAILED"] } }],
      },
      select: { id: true },
    });
    if (clash) throw new ConflictException(GENERIC_CONFLICT);

    // 2. Conflit côté Axelor
    try {
      if ((await this.axelor.userExists(login)) || (await this.axelor.userEmailExists(email))) {
        throw new ConflictException(GENERIC_CONFLICT);
      }
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      this.log.error(`Vérification Axelor impossible : ${(e as Error).message}`);
      throw new ServiceUnavailableException("Service momentanément indisponible, réessayez dans un instant.");
    }

    // 3. Création du tenant (sans mot de passe)
    const normalizedCountry = country || "CH";
    const tenant = await this.prisma.tenant.create({
      data: {
        companyName,
        taxId,
        country: normalizedCountry,
        // Devise d'Axelor : AXELOR_DEFAULT_CURRENCY (CHF) l'emporte sur la devise du pays d'inscription.
        currency: this.config.get<string>("AXELOR_DEFAULT_CURRENCY") || currencyForCountry(normalizedCountry),
        plan: dto.plan,
        email,
        login,
        name,
        simpleUser: Boolean(dto.simpleUser),
        language: dto.language ?? "fr",
      },
    });

    // 4. Session Stripe. En cas d'échec, on libère l'e-mail et le login au lieu de les bloquer 24 h.
    try {
      const checkoutUrl = await this.billing.createCheckoutSession(tenant.id, dto.plan);
      return { tenantId: tenant.id, checkoutUrl };
    } catch (e) {
      await this.prisma.tenant.delete({ where: { id: tenant.id } }).catch(() => undefined);
      this.log.error(`Création de la session Stripe impossible : ${(e as Error).message}`);
      throw new ServiceUnavailableException("Le paiement est momentanément indisponible, réessayez dans un instant.");
    }
  }

  private async discardUnpaid(email: string) {
    const pending = await this.prisma.tenant.findMany({
      where: { email, status: "PENDING_PAYMENT", stripeSubscriptionId: null, axelorUserId: null },
      select: { id: true, stripeCustomerId: true },
    });
    for (const t of pending) {
      try {
        if (t.stripeCustomerId && !(await this.billing.releaseUnpaidCheckout(t.stripeCustomerId))) continue;
        await this.prisma.tenant.delete({ where: { id: t.id } });
      } catch (e) {
        this.log.warn(`Demande non payée ${t.id} conservée : ${(e as Error).message}`);
      }
    }
  }

  /** Essai gratuit d'un particulier : pas de Stripe, le compte est provisionné directement. */
  async registerTrial(dto: RegisterTrialDto) {
    const email = dto.email.toLowerCase();
    if (RESERVED_LOGINS.has(email.split("@")[0])) throw new ConflictException(GENERIC_CONFLICT);

    const used = await this.prisma.trialUsage.findUnique({ where: { email } });
    const clash = await this.prisma.tenant.findFirst({
      where: { OR: [{ login: email }, { email }] },
      select: { id: true },
    });
    if (used || clash) throw new ConflictException(GENERIC_CONFLICT);

    let companyName = "Particulier PRT_2027";
    let country = dto.country?.toUpperCase() || "CH";
    try {
      if ((await this.axelor.userExists(email)) || (await this.axelor.userEmailExists(email))) {
        throw new ConflictException(GENERIC_CONFLICT);
      }
      const company = await this.axelor.findCompanyByTaxId("PRT_2027");
      if (company) {
        companyName = company.name;
        country = company.country ?? "CH";
      }
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      this.log.error(`Vérification Axelor impossible : ${(e as Error).message}`);
      throw new ServiceUnavailableException("Service momentanément indisponible, réessayez dans un instant.");
    }

    // Les deux écritures ensemble : la clé unique sur l'e-mail bloque aussi deux demandes simultanées.
    let tenantId: string;
    try {
      const [, tenant] = await this.prisma.$transaction([
        this.prisma.trialUsage.create({ data: { email } }),
        this.prisma.tenant.create({
          data: {
            companyName,
            taxId: "PRT_2027",
            country,
            currency: this.config.get<string>("AXELOR_DEFAULT_CURRENCY") || currencyForCountry(country),
            plan: TRIAL_PLAN,
            email,
            login: email,
            name: dto.name,
            simpleUser: true,
            language: dto.language ?? "fr",
            status: "PAID", // accepté par le worker ; aucun paiement n'est attendu
            currentPeriodEnd: new Date(Date.now() + TRIAL_DAYS * 24 * 3600 * 1000),
          },
        }),
      ]);
      tenantId = tenant.id;
    } catch (e) {
      this.log.warn(`Essai non créé : ${(e as Error).message}`);
      throw new ConflictException(GENERIC_CONFLICT);
    }

    try {
      await this.provisioning.enqueueProvision(tenantId);
    } catch (e) {
      this.log.error(`Mise en file de l'essai impossible : ${(e as Error).message}`);
      await this.prisma.tenant.delete({ where: { id: tenantId } }).catch(() => undefined);
      await this.prisma.trialUsage.delete({ where: { email } }).catch(() => undefined);
      throw new ServiceUnavailableException("Service momentanément indisponible, réessayez dans un instant.");
    }
    return { tenantId };
  }

  /** Renouvellement d'un compte existant : l'identité Axelor est conservée, seul le paiement est relancé. */
  async renew(dto: RenewSubscriptionDto) {
    const email = dto.email.trim().toLowerCase();
    const tenant = await this.prisma.tenant.findUnique({ where: { login: email } });
    if (
      !tenant ||
      tenant.taxId !== dto.taxId.trim() ||
      !tenant.axelorUserId ||
      ["PENDING_PAYMENT", "PROVISIONING"].includes(tenant.status)
    ) {
      throw new NotFoundException("Aucun abonnement renouvelable n’a été trouvé pour cet e-mail.");
    }

    try {
      const checkoutUrl = await this.billing.createCheckoutSession(tenant.id, dto.plan, true);
      return { tenantId: tenant.id, checkoutUrl };
    } catch (e) {
      this.log.error(`Création du paiement de renouvellement impossible : ${(e as Error).message}`);
      throw new ServiceUnavailableException("Le paiement est momentanément indisponible, réessayez dans un instant.");
    }
  }

  /**
   * Étape 2 : appelée par le frontend. Tant que le compte n'est pas actif, seul le statut est renvoyé.
   * Une fois actif : login et nom de société, et l'e-mail MASQUÉ (a***@domaine), pour la page de confirmation.
   */
  async status(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, login: true, email: true, name: true, companyName: true },
    });
    if (!t) throw new NotFoundException("Inscription introuvable.");
    if (t.status !== "ACTIVE") return { status: t.status };
    return { status: t.status, login: t.login, name: t.name, companyName: t.companyName, email: maskEmail(t.email) };
  }
}