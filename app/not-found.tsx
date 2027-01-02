import Link from "next/link";
import ui from "./components/ui.module.css";
export default function NotFound() {
  return (
    <main className={ui.page}>
      <div className={ui.content}>
        <h1>Página indisponível</h1>
        <p>Confira o link ou volte à sua Aliança.</p>
        <Link href="/">Voltar ao início</Link>
      </div>
    </main>
  );
}
