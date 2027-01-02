import LoginForm from "./LoginForm";

interface LoginPageProps {
  searchParams: Promise<{ redirect_to?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const rawRedirectTo =
    typeof params.redirect_to === "string" ? params.redirect_to : undefined;

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <h1 className="auth-title">Entrar no Aliança</h1>
        <p>Receba por e-mail um link para acessar seu grupo e suas metas.</p>
        <LoginForm redirectTo={rawRedirectTo} />
      </section>
    </main>
  );
}
