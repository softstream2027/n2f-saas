import type { AxiosInstance, AxiosRequestConfig, AxiosResponse } from "axios";

/** Session Axelor (cookies + CSRF) pour les appels serveur à serveur, sans authentification Basic. */
export class AxelorSession {
  private cookies = new Map<string, string>();
  private loginPromise: Promise<void> | null = null;

  constructor(
    private readonly http: AxiosInstance,
    private readonly username: string,
    private readonly password: string,
  ) {}

  async request(config: AxiosRequestConfig): Promise<AxiosResponse> {
    for (let attempt = 0; ; attempt++) {
      await this.ensureLogin();
      const session = this.cookies.get("JSESSIONID");

      const res = await this.http.request({
        ...config,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Cookie: this.cookieHeader(this.cookies),
          "X-CSRF-Token": this.cookies.get("CSRF-TOKEN") ?? "",
        },
      });

      const sameSession = this.cookies.get("JSESSIONID") === session;
      // Session expirée ou refusée : une seule reconnexion.
      if (attempt === 0 && (res.status === 401 || res.status === 403)) {
        if (sameSession) this.cookies = new Map();
        continue;
      }
      if (sameSession) this.readCookies(res, this.cookies);
      return res;
    }
  }

  private async ensureLogin(): Promise<void> {
    if (this.cookies.has("JSESSIONID")) return;
    // Une seule connexion à la fois, même avec des appels en parallèle.
    this.loginPromise ??= this.login().finally(() => (this.loginPromise = null));
    await this.loginPromise;
  }

  private async login(): Promise<void> {
    const res = await this.http.post("/callback", {
      username: this.username,
      password: this.password,
    });
    const jar = new Map<string, string>();
    this.readCookies(res, jar);
    if (res.status >= 400 || !jar.has("JSESSIONID")) {
      throw new Error(`Connexion N2F échouée : HTTP ${res.status}`);
    }
    // Si le jeton CSRF n'est pas arrivé avec la connexion, un GET permet de l'obtenir.
    if (!jar.has("CSRF-TOKEN")) {
      const info = await this.http.get("/ws/app/info", { headers: { Cookie: this.cookieHeader(jar) } });
      this.readCookies(info, jar);
    }
    this.cookies = jar;
  }

  private cookieHeader(jar: Map<string, string>): string {
    return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  private readCookies(res: AxiosResponse, jar: Map<string, string>): void {
    for (const line of res.headers["set-cookie"] ?? []) {
      const pair = line.split(";")[0];
      const i = pair.indexOf("=");
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  }
}
