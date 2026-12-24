import nodemailer from "nodemailer";

export const runtime = "nodejs";

// Limite simple en mémoire : 5 messages par adresse IP toutes les 10 minutes
const WINDOW_MS = 10 * 60 * 1000;
const hits = new Map<string, number[]>();

function tooMany(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= 5) return true;
  hits.set(ip, [...recent, now]);
  return false;
}

const reply = (status: number, message: string) => Response.json({ message }, { status });

export async function POST(request: Request) {
  const data = await request.json().catch(() => null);
  const text = (key: string) => (typeof data?.[key] === "string" ? (data[key] as string).trim() : "");

  // Champ piège invisible : seuls les robots le remplissent
  if (text("website")) return reply(200, "Message envoyé.");

  const name = text("name");
  const email = text("email");
  const subject = text("subject").replace(/[\r\n]+/g, " ");
  const message = text("message");

  if (
    !name || name.length > 100 ||
    !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) || email.length > 180 ||
    !subject || subject.length > 150 ||
    !message || message.length > 5000
  ) {
    return reply(400, "Vérifiez les champs du formulaire.");
  }

  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, SUPPORT_EMAIL } = process.env;
  if (!SMTP_HOST || !SUPPORT_EMAIL || !(SMTP_FROM || SMTP_USER)) {
    console.error("Support : configuration SMTP incomplète");
    return reply(503, "Le support par e-mail est momentanément indisponible.");
  }

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "inconnue";
  if (tooMany(ip)) return reply(429, "Trop de messages. Réessayez dans quelques minutes.");

  try {
    const port = Number(SMTP_PORT || 587);
    const transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    });
    await transport.sendMail({
      from: SMTP_FROM || SMTP_USER,
      to: SUPPORT_EMAIL,
      replyTo: { name, address: email },
      subject: `[Support] ${subject}`,
      text: `${message}\n\n${name}\n${email}`,
    });
    return reply(200, "Message envoyé.");
  } catch (error) {
    console.error("Support : envoi impossible", error);
    return reply(502, "L’envoi a échoué. Réessayez dans un instant.");
  }
}
