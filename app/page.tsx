import { ConfettiCelebration } from "@/app/components/ConfettiCelebration";
import Link from "next/link";

export default function Home() {
  return (
    <main className="construction-page">
      <section
        className="construction-card"
        aria-labelledby="construction-heading"
      >
        <header className="brand-header">
          <div className="brand-emblem" aria-hidden="true">
            <svg
              width="52"
              height="36"
              viewBox="0 0 52 36"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <circle
                cx="19"
                cy="18"
                r="12.5"
                stroke="#D4623F"
                strokeWidth="2.2"
              />
              <circle
                cx="33"
                cy="18"
                r="12.5"
                stroke="#4C8265"
                strokeWidth="2.2"
              />
            </svg>
          </div>
          <span className="brand-wordmark">Aliança</span>
        </header>

        <h1 id="construction-heading" className="construction-title">
          Em Construção
        </h1>

        <hr className="construction-divider" aria-hidden="true" />

        <p className="construction-message">
          Estamos neste exato momento construindo a Alianca, um lugar para você
          e quem você se importa melhorarem juntos
        </p>

        <Link href="/metas" className="auth-link" prefetch={false}>
          Acessar minhas metas
        </Link>
        <ConfettiCelebration />
      </section>

      <footer className="construction-footer">
        Em breve · Feito com cuidado para quem caminha junto
      </footer>
    </main>
  );
}
