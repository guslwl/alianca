"use client";
import ui from "./components/ui.module.css";
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className={ui.page}>
      <div className={ui.content}>
        <div className={ui.stack}>
          <h1>Não foi possível abrir a página</h1>
          <button onClick={retry}>Tentar de novo</button>
          <a href="/grupo">Voltar ao grupo</a>
        </div>
      </div>
    </main>
  );
}
