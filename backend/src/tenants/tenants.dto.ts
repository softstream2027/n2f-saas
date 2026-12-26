import { Transform } from "class-transformer";
import { IsEmail, IsIn, IsOptional, IsString, Length, MaxLength } from "class-validator";
import { PLAN_KEYS } from "../config";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const toBool = ({ value }: { value: unknown }) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value === "true" || value === "1";
  return Boolean(value);
};

export class RegisterDto {
  @Transform(trim)
  @IsOptional()
  @IsString({ message: "Le nom de la société doit être une chaîne de caractères." })
  @Length(2, 150, { message: "Le nom de la société doit contenir entre 2 et 150 caractères." })
  companyName?: string;

  /** Code Societe (CHE) / UID / n° TVA */
  @Transform(trim)
  @IsString({ message: "Le Code Societe (CHE) doit être une chaîne de caractères." })
  @Length(3, 30, { message: "Le Code Societe (CHE) doit contenir entre 3 et 30 caractères." })
  taxId: string;

  @Transform(trim)
  @IsOptional()
  @IsString({ message: "Le pays doit être une chaîne de caractères." })
  @Length(2, 2, { message: "Le pays doit contenir exactement 2 caractères." })
  country?: string;

  @Transform(toBool)
  @IsOptional()
  simpleUser?: boolean;

  @Transform(trim)
  @IsEmail({}, { message: "L'e-mail professionnel est invalide." })
  @MaxLength(180, { message: "L'e-mail professionnel ne doit pas dépasser 180 caractères." })
  email: string;

  @Transform(trim)
  @IsString({ message: "Le nom / prénom doit être une chaîne de caractères." })
  @Length(2, 100, { message: "Le nom / prénom doit contenir entre 2 et 100 caractères." })
  name: string;

  @IsOptional()
  @IsIn(["fr", "de", "it", "en"], { message: "La langue sélectionnée est invalide." })
  language?: string;

  // Le champ password n'est plus requis : le mot de passe est généré par Axelor et envoyé par e-mail.
  @IsIn(PLAN_KEYS as unknown as string[], { message: "Le plan sélectionné est invalide." })
  plan: string;
}

export class RenewSubscriptionDto {
  @Transform(trim)
  @IsString({ message: "Le Code Societe (CHE) doit être une chaîne de caractères." })
  @Length(3, 30, { message: "Le Code Societe (CHE) doit contenir entre 3 et 30 caractères." })
  taxId: string;

  @Transform(trim)
  @IsEmail({}, { message: "L'e-mail professionnel est invalide." })
  @MaxLength(180, { message: "L'e-mail professionnel ne doit pas dépasser 180 caractères." })
  email: string;

  @IsIn(PLAN_KEYS as unknown as string[], { message: "Le plan sélectionné est invalide." })
  plan: string;
}

export class ConfirmDto {
  @IsString({ message: "L'identifiant de souscription est invalide." })
  @Length(5, 100, { message: "L'identifiant de souscription doit contenir entre 5 et 100 caractères." })
  subscriptionId: string;
}

export class RegisterTrialDto {
  @IsOptional()
  @IsIn(["fr", "de", "it", "en"], { message: "La langue sélectionnée est invalide." })
  language?: string;

  @Transform(trim)
  @IsEmail({}, { message: "L'e-mail est invalide." })
  @MaxLength(180, { message: "L'e-mail ne doit pas dépasser 180 caractères." })
  email: string;

  @Transform(trim)
  @IsString({ message: "Le nom / prénom doit être une chaîne de caractères." })
  @Length(2, 100, { message: "Le nom / prénom doit contenir entre 2 et 100 caractères." })
  name: string;

  @Transform(trim)
  @IsOptional()
  @IsString({ message: "Le pays doit être une chaîne de caractères." })
  @Length(2, 2, { message: "Le pays doit contenir exactement 2 caractères." })
  country?: string;
}