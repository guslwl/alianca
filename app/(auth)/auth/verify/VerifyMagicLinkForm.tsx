"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

interface VerifyMagicLinkFormProps {
  token: string | null;
}

export default function VerifyMagicLinkForm({
  token,
}: VerifyMagicLinkFormProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return (
      <div className="auth-form">
        <p className="auth-error" role="alert">
          Link de acesso ausente ou incompleto.
        </p>
        <Link className="auth-link" href="/login">
          Solicitar novo link
        </Link>
      </div>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/v1/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token }),
      });

      const body = (await response.json()) as {
        message?: string;
        redirect_to?: string;
      };

      if (!response.ok) {
        setError(body.message ?? "Link de acesso inválido ou expirado.");
        return;
      }

      router.replace(body.redirect_to || "/");
      router.refresh();
    } catch {
      setError("Não foi possível confirmar o acesso.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={handleSubmit}>
      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}

      <button type="submit" className="auth-button" disabled={submitting}>
        {submitting ? "Entrando..." : "Entrar na Aliança"}
      </button>

      {error ? (
        <Link className="auth-link" href="/login">
          Solicitar novo link
        </Link>
      ) : null}
    </form>
  );
}
