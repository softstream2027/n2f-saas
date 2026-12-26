import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job, UnrecoverableError } from "bullmq";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../core/prisma.service";
import { AxelorService } from "../axelor/axelor.service";
import { MailService } from "../mail/mail.service";
import { accessWindow, toAxelorDate } from "../core/validity";

/**
 * Groupes Axelor trop permissifs pour des abonnés (accès aux données d'autres sociétés, gestion des utilisateurs…).
 * Garde-fou : tant que ALLOW_UNSAFE_GROUP n'est pas "true" (développement uniquement), le provisionnement est refusé.
 */
const UNSAFE_GROUPS = new Set(["NDF", "ERP", "MGT", "VTE", "admins", "Admin N2F"]);

function slug(name: string, max = 8): string {
  const s = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, max);
  return s.padEnd(4, "X");
}

/** Localisation Axelor correspondant à la langue choisie à l'inscription. */
const LOCALIZATIONS: Record<string, string> = { fr: "fr-fr", de: "de-de", it: "it-it", en: "en-us" };

@Processor("provisioning")
export class ProvisioningProcessor extends WorkerHost {
  private readonly logger = new Logger(ProvisioningProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly axelor: AxelorService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {
    super();
  }

  async process(job: Job<any>) {
    switch (job.name) {
      case "provision-tenant":
        return this.provision(job);
      case "manage-access":
        return this.manageAccess(job);
      default:
        this.logger.warn(`Job ignoré : ${job.name}`);
        return;
    }
  }

  private graceDays(): number {
    return Number(this.config.get<string>("ACCESS_GRACE_DAYS", "3"));
  }

  private validityType(): string {
    return this.config.get<string>("AXELOR_USER_VALIDITY_TYPE", "date");
  }

  private numberEnv(key: string): number | undefined {
    const v = this.config.get<string>(key);
    const n = v ? Number(v) : NaN;
    return Number.isFinite(n) ? n : undefined;
  }

  private isLastAttempt(job: Job): boolean {
    return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  }

  private async markJob(jobId: string | undefined, status: string, attempts: number, lastError: string | null) {
    if (!jobId) return;
    await this.prisma.provisioningJob
      .update({
        where: { id: jobId },
        data: {
          status,
          attempts,
          lastError,
          processedAt: status === "DONE" || status === "FAILED" ? new Date() : null,
        },
      })
      .catch(() => undefined);
  }

  /**
   * Provisionnement REPRENABLE : chaque étape n'est exécutée que si son résultat n'est pas déjà enregistré
   * dans le tenant. Une panne en cours de route ne crée ni doublon de partenaire, ni société orpheline réutilisée.
   *
   * Deux parcours :
   *  - nouvelle société (simpleUser = false) : société créée, utilisateur du groupe AXELOR_CLIENT_GROUP_MANAGER (HRM),
   *    isBpmAdministrator = true sur l'utilisateur et hrManager = true sur l'employé ;
   *  - rattachement (simpleUser = true) : société EXISTANTE (retrouvée par Code Societe (CHE) ), utilisateur du groupe
   *    AXELOR_CLIENT_GROUP_USER (mobile.hr), employé avec managerUser = responsable de la société.
   */
  private async provision(job: Job<{ jobId?: string; tenantId: string }>) {
    const { tenantId, jobId } = job.data;
    this.logger.log(`Provisioning Axelor : tenant ${tenantId}, tentative ${job.attemptsMade + 1}`);

    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      this.logger.error(`Tenant introuvable : ${tenantId}`);
      return;
    }
    const wasActive = tenant.status === "ACTIVE";
    if (wasActive && tenant.axelorEmployeeId) {
      this.logger.log(`Tenant ${tenantId} déjà actif : rien à faire.`);
      await this.markJob(jobId, "DONE", job.attemptsMade + 1, null);
      return;
    }
    if (wasActive) {
      this.logger.warn(`Tenant ${tenantId} actif sans fiche employé : réparation.`);
    } else if (!["PROVISIONING", "PAID", "FAILED"].includes(tenant.status)) {
      this.logger.warn(`Provisioning refusé : statut ${tenant.status} (paiement non confirmé ?)`);
      return;
    }

    try {
      // Rattachement à une société existante, ou création d'une nouvelle société
      const isIndividual = tenant.plan.startsWith("particulier-");
      const isJoin = Boolean(tenant.simpleUser) && !isIndividual;

      const groupCode = isJoin || isIndividual
        ? this.config.get<string>("AXELOR_CLIENT_GROUP_USER", "mobile.hr")
        : this.config.get<string>("AXELOR_CLIENT_GROUP_MANAGER", "HRM");
      if (UNSAFE_GROUPS.has(groupCode) && this.config.get<string>("ALLOW_UNSAFE_GROUP") !== "true") {
        throw new UnrecoverableError(
          `Le groupe Axelor "${groupCode}" est trop permissif pour des abonnés. Créez un groupe dédié ` +
            `(rôle minimal, permissions filtrées par société) ou, en développement seulement, ALLOW_UNSAFE_GROUP=true.`,
        );
      }

      // Devise : AXELOR_DEFAULT_CURRENCY l'emporte
      const defaultCurrency = this.config.get<string>("AXELOR_DEFAULT_CURRENCY", "CHF");
      const currencyId = await this.axelor.currencyId(defaultCurrency);

      const groupId = await this.axelor.groupId(groupCode);
      const language = LOCALIZATIONS[tenant.language] ? tenant.language : "fr";
      const localizationCode = LOCALIZATIONS[language];
      const localizationId = await this.axelor.localizationId(localizationCode);
      const printingSettingsId = await this.axelor.printingSettingsId(
        this.config.get<string>("AXELOR_PRINTING_SETTINGS_NAME", "Default print settings"),
      );

      const companyCode = tenant.taxId.trim();
      if (tenant.companyCode !== companyCode) {
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { companyCode } });
      }

      // 1. Partenaire de la société (nouvelle société uniquement : en rattachement, il existe déjà)
      let partnerId = tenant.axelorPartnerId;
      if (!partnerId && (!isJoin || isIndividual)) {
        partnerId = await this.axelor.createPartner({
          name: isIndividual ? "Particulier PRT_2027" : tenant.companyName,
          taxId: isIndividual ? "PRT_2027" : tenant.taxId,
          companyId: undefined,
        });
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorPartnerId: partnerId } });
      }

      // 2. Société
      let companyId = tenant.axelorCompanyId;
      let createdIndividualCompany = false;
      if (!companyId) {
        if (isJoin && !isIndividual) {
          // Rattachement employé : on ne crée JAMAIS de société, on la retrouve par son code fiscal
          companyId = await this.axelor.findCompanyByCodeOnly(companyCode);
          if (!companyId) {
            throw new UnrecoverableError(
              `Rattachement impossible : aucune société Axelor avec le code fiscal "${companyCode}".`,
            );
          }
        } else {
          companyId = await this.axelor.findCompanyByCodeOnly(companyCode);
          if (!companyId) {
            const nameTaken = await this.axelor.companyNameExists(tenant.companyName);
            companyId = await this.axelor.createCompany({
              name: isIndividual ? "Particulier PRT_2027" : (nameTaken ? `${tenant.companyName} (${companyCode})` : tenant.companyName),
              code: companyCode,
              partnerId: partnerId as number,
              currencyId,
              printingSettingsId,
              // La société des particuliers est commune : elle reste en français.
              localizationId: isIndividual ? await this.axelor.localizationId("fr-fr") : localizationId,
            });
            if (isIndividual) {
              createdIndividualCompany = true;
              await this.prisma.tenant.update({
                where: { id: tenantId },
                data: { axelorIndividualCompanyInitialized: true },
              });
            }
          }
        }
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorCompanyId: companyId } });
      }

      await this.axelor.setupAccounting(companyId);
      if (!isJoin) {
        await this.axelor.copyProductFamilyAccountManagement(companyId);
      }

      // Rattachement : le responsable de la société (isBpmAdministrator) doit exister, vérifié AVANT de créer quoi que ce soit
      let managerUserId: number | undefined;
      if (isJoin) {
        const found = await this.axelor.findCompanyManagerUserId(companyId);
        if (!found) {
          throw new UnrecoverableError(
            `La société ${companyId} n'a aucun responsable (utilisateur actif avec isBpmAdministrator). ` +
              `Désignez-en un dans Axelor puis relancez le provisioning.`,
          );
        }
        managerUserId = found;
      }

      // Administration par défaut uniquement lors de la création initiale de PRT_2027
      if (isIndividual) {
        let foundIndividualManager = await this.axelor.findCompanyManagerUserId(companyId);
        if (!foundIndividualManager) {
          const fixedLogin = "admin_PRT_2027";
          const fixedEmail = "PRT_2027@gmail.com";
          const existingAdmin = await this.axelor.findUser(fixedLogin);

          if (existingAdmin) {
            if (existingAdmin.activeCompanyId !== companyId) {
              throw new UnrecoverableError(`L'utilisateur ${fixedLogin} existe déjà dans une autre société Axelor.`);
            }
            foundIndividualManager = existingAdmin.id;
            await this.axelor.setUserBpmAdministrator(existingAdmin.id, true);
            if (!existingAdmin.employeeId) {
              const partnerIdForAdmin = existingAdmin.partnerId ?? await this.axelor.createUserPartner({
                name: fixedLogin,
                emailAddressId: await this.axelor.createEmailAddress(fixedEmail),
                companyId,
              });
              const repairedEmployeeId = await this.axelor.createEmployee({
                name: fixedLogin,
                email: fixedEmail,
                companyId,
                contactPartnerId: partnerIdForAdmin,
                hrManager: true,
              });
              await this.axelor.setUserEmployee(existingAdmin.id, repairedEmployeeId);
            }
          } else {
            const fixedEmailAddressId = await this.axelor.createEmailAddress(fixedEmail);
            const fixedPartnerId = await this.axelor.createUserPartner({
              name: fixedLogin,
              emailAddressId: fixedEmailAddressId,
              companyId,
            });
            const fixedEmployeeId = await this.axelor.createEmployee({
              name: fixedLogin,
              email: fixedEmail,
              companyId,
              contactPartnerId: fixedPartnerId,
              hrManager: true,
            });
            const fixedManagerGroupCode = this.config.get<string>("AXELOR_CLIENT_GROUP_MANAGER", "HRM");
            const fixedManagerGroupId = await this.axelor.groupId(fixedManagerGroupCode);
            // Compte technique : sa validité ne dépend pas de l'abonnement (ou de l'essai) du premier particulier.
            const { activateOn, expiresOn } = accessWindow(new Date(Date.now() + 365 * 24 * 3600 * 1000), 0);

            const adminResult = await this.axelor.createUser({
              login: fixedLogin,
              name: fixedLogin,
              email: fixedEmail,
              companyId,
              groupId: fixedManagerGroupId,
              partnerId: fixedPartnerId,
              employeeId: fixedEmployeeId,
              isBpmAdministrator: true,
              language: "fr",
              localizationId: await this.axelor.localizationId("fr-fr"),
              activateOn: toAxelorDate(activateOn, this.validityType()),
              expiresOn: toAxelorDate(expiresOn, this.validityType())
            });
            foundIndividualManager = adminResult.userId;
            await this.axelor.setUserEmployee(adminResult.userId, fixedEmployeeId);
          }
        }
        managerUserId = foundIndividualManager ?? undefined;
      }

      // Rattachement économique du tiers partenaire à la société active
      if (partnerId) {
        const partner = await this.axelor.getPartner(partnerId);
        const partnerCompanySet = (partner?.companySet ?? [])
          .map((c: any) => c?.id)
          .filter((id: number | undefined) => typeof id === "number");
        if (!partnerCompanySet.includes(companyId)) {
          await this.axelor.updatePartnerCompanySet(partnerId, companyId);
        }
      }

      // 3. Séquence de numérotation des notes de frais
      let sequenceId = tenant.axelorSequenceId;
      if (!sequenceId) {
        sequenceId =
          (await this.axelor.findExpenseSequenceId(companyId)) ??
          (await this.axelor.createExpenseSequence({
            companyId,
            name: "N° de note de frais",
            prefix: this.config.get<string>("EXPENSE_SEQ_PREFIX", "NF%YY"),
            padding: 4,
          }));
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorSequenceId: sequenceId } });
      }

      // 4. Configuration RH de la société
      let hrConfigId = tenant.axelorHrConfigId;
      if (!hrConfigId) {
        // Modèles d'impression : id forcé par l'env, sinon recherche par nom
        const expenseReportTemplateId =
          this.numberEnv("HR_EXPENSE_REPORT_TEMPLATE_ID") ?? (await this.axelor.printingSettingsId("Expense"));
        const annualReportTemplateId =
          this.numberEnv("HR_ANNUAL_REPORT_TEMPLATE_ID") ??
          (await this.axelor.printingSettingsId("EmployeeAnnualReport"));

        // Produit « frais kilométriques » : id forcé par l'env, sinon recherche par code
        const kilometricExpenseProduct =
          this.numberEnv("HR_KILOMETRIC_PRODUCT_ID") ??
          (await this.axelor.productId(this.config.get<string>("HR_KILOMETRIC_PRODUCT_CODE", "NDF-0004")));

        hrConfigId =
          (await this.axelor.findHrConfigId(companyId)) ??
          (await this.axelor.createHrConfig({
            companyId,
            sequenceId,
            expenseReportTemplateId,
            annualReportTemplateId,
            kilometricExpenseProduct,
          }));
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorHrConfigId: hrConfigId } });
      }

      // 5. Adresse e-mail et Tiers (personne) liés à l'utilisateur
      let userPartnerId = tenant.axelorUserPartnerId;
      if (!userPartnerId) {
        this.logger.log(`Création de l'EmailAddress pour ${tenant.email}...`);
        const emailAddressId = await this.axelor.createEmailAddress(tenant.email);

        this.logger.log(`Création du Tiers pour ${tenant.name || tenant.login}...`);
        userPartnerId = await this.axelor.createUserPartner({ name: tenant.name || tenant.login, emailAddressId, companyId });
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorUserPartnerId: userPartnerId } });
      }
      const userPartner = await this.axelor.getPartner(userPartnerId);
      const userCompanySet = (userPartner?.companySet ?? [])
        .map((c: any) => c?.id)
        .filter((id: number | undefined) => typeof id === "number");
      if (!userCompanySet.includes(companyId)) {
        await this.axelor.updatePartnerCompanySet(userPartnerId, companyId);
      }

      // 6. Utilisateur (validité = période payée + jours de grâce)
      let userId = tenant.axelorUserId;

      if (!userId) {
        // Mot de passe temporaire : n'existe qu'en mémoire, pour l'utilisateur créé par CETTE exécution
        let plainPassword: string | null = null;

        const existing = await this.axelor.findUser(tenant.login);
        if (existing) {
          if (existing.activeCompanyId === companyId) {
            userId = existing.id; // Reprise d'une tentative précédente
          } else {
            throw new UnrecoverableError(`Le login "${tenant.login}" est déjà utilisé dans Axelor.`);
          }
        } else {
          // Pas de jours de grâce pour un essai.
          const grace = tenant.plan === "particulier-trial" ? 0 : this.graceDays();
          const { activateOn, expiresOn } = accessWindow(tenant.currentPeriodEnd, grace);

          const userResult = await this.axelor.createUser({
            login: tenant.login,
            name: tenant.name || tenant.login,
            email: tenant.email,
            companyId,
            groupId,
            partnerId: userPartnerId,
            language,
            localizationId,
            isBpmAdministrator: isJoin ? false : (isIndividual ? false : true),
            activateOn: toAxelorDate(activateOn, this.validityType()),
            expiresOn: toAxelorDate(expiresOn, this.validityType()),
          });
          userId = userResult.userId;
          plainPassword = userResult.plainPassword;
        }
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorUserId: userId } });

        // 6.1 E-mail d'accès (identifiant + mot de passe), envoyé par le backend tout de suite pour un
        // utilisateur qu'on vient de créer : plainPassword est perdu si une étape suivante échoue puis
        // est rejouée. Un échec d'envoi ne doit pas relancer tout le provisioning.
        if (plainPassword) {
          const sent = await this.mail.sendWelcome(tenant.email, tenant.companyName, tenant.login, plainPassword);
          if (!sent) {
            this.logger.error(
              `E-mail d'accès NON envoyé à ${tenant.email} : réinitialiser le mot de passe de ${tenant.login} dans Axelor.`,
            );
          }
        }
      }

      // 6.5 Création et liaison de la fiche Employé (RH)
      //     nouvelle société : hrManager = true ; rattachement : managerUser = responsable de la société
      let employeeId = tenant.axelorEmployeeId;
      if (!employeeId) {
        this.logger.log(`Création de la fiche employé pour ${tenant.login}...`);
        employeeId = await this.axelor.createEmployee({
          name: tenant.name || tenant.login,
          email: tenant.email,
          companyId,
          contactPartnerId: userPartnerId,
          hrManager: isIndividual ? false : !isJoin,
          managerUserId,
        });
        await this.prisma.tenant.update({ where: { id: tenantId }, data: { axelorEmployeeId: employeeId } });
        // Lier l'utilisateur à l'employé
        await this.axelor.setUserEmployee(userId, employeeId);
      }

      // 6.6 Véhicule de l'employé (barème kilométrique), hors du bloc ci-dessus pour être rejoué en cas d'échec.
      //     Idempotent : rien n'est créé si l'employé a déjà un véhicule.
      const kilometricAllowParamId = this.numberEnv("HR_KILOMETRIC_ALLOW_PARAM_ID") ?? 2;
      if (!(await this.axelor.findEmployeeVehicleId(employeeId))) {
        await this.axelor.createEmployeeVehicle({
          employeeId,
          kilometricAllowParamId,
          startDate: new Date().toISOString().slice(0, 10),
        });
      }

      // 7. Types comptables « dette » autorisés sur les journaux BNQ et ACH
      if (!isJoin) {
        await this.axelor.ensureJournalDebtAccountTypes(companyId, "BNQ");
        await this.axelor.ensureJournalDebtAccountTypes(companyId, "ACH");
      }

      // 7.1 Informations bancaires de la société : RIB par défaut et liste des RIB.
      // Un BankDetails existe déjà sur une société retrouvée/rattachée : l'appel reste idempotent.
      if (!isJoin) {
        await this.axelor.ensureCompanyBankDetails(
          companyId,
          partnerId as number,
          tenant.companyName,
          companyCode,
        );
      }

      // 8. Mise à jour finale
      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: { status: "ACTIVE", lastError: null, provisionedAt: tenant.provisionedAt ?? new Date() },
      });
      await this.markJob(jobId, "DONE", job.attemptsMade + 1, null);
      this.logger.log(
        `✓ Provisioning terminé : ${tenant.companyName} (${isJoin ? "rattachement" : "nouvelle société"}, ` +
          `société ${companyId}, groupe ${groupCode}, utilisateur ${userId}, employé ${employeeId})`,
      );
    } catch (error: any) {
      const message: string = error?.message ?? String(error);
      const permanent = error instanceof UnrecoverableError;
      const last = this.isLastAttempt(job);
      this.logger.error(`✗ Provisioning ${tenantId} (tentative ${job.attemptsMade + 1}) : ${message}`);

      await this.markJob(jobId, permanent || last ? "FAILED" : "RETRY", job.attemptsMade + 1, message);
      if ((permanent || last) && !wasActive && !(await this.discardFailedTrial(tenantId))) {
        await this.prisma.tenant.update({
          where: { id: tenantId },
          data: { status: "FAILED", lastError: message.slice(0, 500) },
        });
        // TODO : alerter l'équipe (e-mail / Slack)
      }
      throw error;
    }
  }

  /**
   * Essai en échec définitif sans compte Axelor : on efface la demande pour que la personne puisse recommencer.
   * Une inscription payée, ou dont le compte existe, est toujours conservée. En cas de doute, on conserve.
   */
  private async discardFailedTrial(tenantId: string): Promise<boolean> {
    try {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      if (!t || t.plan !== "particulier-trial" || t.axelorUserId || t.stripeSubscriptionId) return false;
      if (await this.axelor.findUser(t.login)) return false;
      await this.prisma.$transaction([
        this.prisma.tenant.delete({ where: { id: t.id } }),
        this.prisma.trialUsage.deleteMany({ where: { email: t.email } }),
      ]);
      this.logger.log(`Essai ${tenantId} supprimé : aucun compte créé`);
      return true;
    } catch (e) {
      this.logger.warn(`Essai ${tenantId} conservé : ${(e as Error).message}`);
      return false;
    }
  }

  /** Aligne l'accès Axelor sur le statut ACTUEL du tenant (idempotent, insensible à l'ordre des jobs). */
  private async manageAccess(job: Job<{ tenantId: string; enable: boolean }>) {
    const { tenantId } = job.data;
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant?.axelorUserId) {
      this.logger.warn(`Gestion d'accès ignorée : tenant ${tenantId} sans utilisateur Axelor.`);
      return;
    }
    const shouldBeBlocked = tenant.status === "SUSPENDED" || tenant.status === "CANCELLED";
    const patch: { blocked: boolean; activateOn?: string; expiresOn?: string } = { blocked: shouldBeBlocked };

    if (tenant.status === "ACTIVE") {
      const { activateOn, expiresOn } = accessWindow(tenant.currentPeriodEnd, this.graceDays());
      patch.activateOn = toAxelorDate(activateOn, this.validityType());
      patch.expiresOn = toAxelorDate(expiresOn, this.validityType());
    }
    await this.axelor.setUserAccess(tenant.axelorUserId, patch);
    this.logger.log(
      `Accès Axelor de ${tenant.login} : ${shouldBeBlocked ? "BLOQUÉ" : "actif"}` +
        `${patch.expiresOn ? `, expire le ${patch.expiresOn}` : ""} (statut ${tenant.status})`,
    );
  }
}