import VerifyMagicLinkForm from "./VerifyMagicLinkForm";

export const dynamic = "force-dynamic";

interface VerifyPageProps {
  searchParams: Promise<{ token?: string | string[] }>;
}

export default async function VerifyPage({ searchParams }: VerifyPageProps) {
  const params = await searchParams;
  const token =
    typeof params.token === "string" && params.token.trim().length > 0
      ? params.token.trim()
      : null;

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <h1 className="auth-title">Confirmar acesso</h1>
        <VerifyMagicLinkForm token={token} />
      </section>
    </main>
  );
}
