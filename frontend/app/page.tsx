import Brand from "@/components/Brand";
import SignupFlow from "@/components/SignupFlow";
import SupportContact from "@/components/SupportContact";

export default function HomePage() {
  return (
    <>
      <header className="site-header">
        <div className="wrap bar">
          <a href="#top" aria-label="ALPHORA BUSINESS, accueil"><Brand /></a>
          <nav className="nav" aria-label="Navigation principale">
            <a href="#inscription">Créer votre espace</a>
            <a href="#application-mobile">Application mobile</a>
            <a href="#support">Support</a>
          </nav>
          <a className="btn btn-primary btn-sm" href="#inscription">Créer mon espace</a>
        </div>
      </header>

      <main id="top">
        <section id="inscription" className="section wrap">
          <div className="section-head">
            <h1>Créez votre espace</h1>
            <p>Renseignez vos informations, acceptez les conditions générales, choisissez votre formule, puis activez votre service de gestion des notes de frais.</p>
          </div>
          <SignupFlow />
        </section>

        <section id="application-mobile" className="section wrap">
          <div className="section-head">
            <h2>Application mobile</h2>
            <p>Consultez et saisissez vos notes de frais depuis votre smartphone.</p>
          </div>
          <div className="download-card">
            <div className="app-links">
              <a className="btn btn-primary app-link" href="/downloads/app-n2f.apk" download="app-n2f.apk">
                <svg className="app-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="currentColor" d="M6.2 8.1 4.7 5.5a.6.6 0 0 1 1-.6l1.6 2.7a9 9 0 0 1 9.4 0l1.6-2.7a.6.6 0 0 1 1 .6l-1.5 2.6a8.6 8.6 0 0 1 3.1 6.6H3.1a8.6 8.6 0 0 1 3.1-6.6ZM8 11.1a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Zm8 0a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8ZM3.1 15.8h17.8v1.1a1.8 1.8 0 0 1-1.8 1.8h-.9v2.1a1.4 1.4 0 0 1-2.8 0v-2.1h-4.8v2.1a1.4 1.4 0 0 1-2.8 0v-2.1h-.9a1.8 1.8 0 0 1-1.8-1.8v-1.1Z" />
                </svg>
                Application mobile Android
              </a>
              <a
                className="btn btn-ghost app-link"
                href="https://apps.apple.com/search?term=N2F"
                target="_blank"
                rel="noreferrer"
              >
                <svg className="app-icon apple-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="currentColor" d="M16.4 12.8c0-2 1.6-3 1.7-3.1a3.7 3.7 0 0 0-2.9-1.6c-1.2-.1-2.4.7-3 .7s-1.5-.7-2.5-.7a3.9 3.9 0 0 0-3.3 2c-1.4 2.4-.4 6 1 8 .7 1 1.4 2 2.4 2s1.3-.6 2.5-.6 1.5.6 2.5.6 1.7-1 2.3-2a9 9 0 0 0 1.1-2.3 3.5 3.5 0 0 1-1.8-3Zm-2-6a3.5 3.5 0 0 0 .8-2.5 3.6 3.6 0 0 0-2.3 1.2 3.3 3.3 0 0 0-.8 2.4 3 3 0 0 0 2.3-1.1Z" />
                </svg>
                Application mobile iPhone
              </a>
            </div>
            <p className="app-download-note">Sur iPhone, le bouton ouvre la recherche de l’application N2F dans l’App Store.</p>
            <ol className="check-list">
              <li>Installez l’application correspondant à votre smartphone.</li>
              <li>Ouvrez-la et connectez-vous avec votre compte ALPHORA BUSINESS.</li>
            </ol>
          </div>
        </section>

        <section id="support" className="section wrap">
          <div className="section-head">
            <h2>Nous contacter par mail</h2>
            <p>Une question sur votre compte, votre abonnement ou l’application ? Écrivez à notre support.</p>
          </div>
          <SupportContact />
        </section>
      </main>

      <footer className="site-footer">
        <div className="wrap foot">
          <Brand light />
          <p>© {new Date().getFullYear()} ALPHORA BUSINESS. Gestion des notes de frais.</p>
        </div>
      </footer>
    </>
  );
}