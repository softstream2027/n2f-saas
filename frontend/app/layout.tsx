import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ALPHORA BUSINESS — Gestion des notes de frais",
  description:
    "Saisie, validation et suivi des notes de frais avec un parcours simple pour les collaborateurs, managers et remboursements.",
};

export const viewport: Viewport = { themeColor: "#F3F5F2" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
