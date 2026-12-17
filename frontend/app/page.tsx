import Brand from "@/components/Brand";
import SignupFlow from "@/components/SignupFlow";

export default function HomePage() {
  return (
    <>
      <header className="site-header">
        <div className="wrap bar">
          <a href="#top" aria-label="SoftStream, accueil"><Brand /></a>
          <nav className="nav" aria-label="Navigation principale">
            <a href="#application-mobile">Application mobile</a>
            <a href="#inscription">Créer votre espace</a>
          </nav>
          <a className="btn btn-primary btn-sm" href="#inscription">Créer mon espace</a>
        </div>
      </header>

      <main id="top">
        <section id="application-mobile" className="section wrap">
          <div className="section-head">
            <h1>Application mobile Android</h1>
            <p>Saisissez vos notes de frais depuis votre smartphone.</p>
          </div>
          <div className="download-card">
            <a className="btn btn-primary" href="/downloads/app-n2f.apk" download="app-n2f.apk">
              Télécharger l’application (.apk)
            </a>
            <ol className="check-list">
              <li>Ouvrez le fichier téléchargé sur votre smartphone Android.</li>
              <li>Si Android le demande, autorisez l’installation depuis cette source.</li>
              <li>Lancez l’application et connectez-vous avec votre compte.</li>
            </ol>
          </div>
        </section>

        <section id="inscription" className="section wrap">
          <div className="section-head">
            <h2>Créez votre espace</h2>
            <p>Renseignez vos informations, acceptez les conditions générales, choisissez votre formule, puis activez votre service de gestion des notes de frais.</p>
          </div>
          <SignupFlow />
        </section>
      </main>

      <footer className="site-footer">
        <div className="wrap foot">
          <Brand light />
          <p>© {new Date().getFullYear()} SoftStream. Gestion des notes de frais.</p>
        </div>
      </footer>
    </>
  );
}