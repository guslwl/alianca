import { cookies } from "next/headers";
import magicLink from "@/models/magic-link";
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

  const requestedEmail = token
    ? await magicLink.getRequestedEmail(
        token,
        (await cookies()).get(magicLink.intentCookie().name)?.value,
      )
    : null;

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <h1 className="auth-title">Confirmar acesso</h1>
        <VerifyMagicLinkForm
          key={token}
          token={token}
          requestedEmail={requestedEmail}
        />
      </section>
    </main>
  );
}
