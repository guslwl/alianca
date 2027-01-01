"use client";

import { useHydrated } from "../../useHydrated";
import Link from "next/link";
import { useState, type FormEvent } from "react";

interface VerifyMagicLinkFormProps {
  token: string | null;
  requestedEmail: string | null;
}

export default function VerifyMagicLinkForm({
  token,
  requestedEmail,
}: VerifyMagicLinkFormProps) {
  const hydrated = useHydrated();
  const [typedEmail, setTypedEmail] = useState("");
  const [replaceUserId, setReplaceUserId] = useState<string | null>();
  const confirming = replaceUserId !== undefined;
  const email = requestedEmail ?? typedEmail;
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
    if (submitting || !hydrated) return;
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/v1/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token, email, replace_user_id: replaceUserId }),
      });

      const body = (await response.json()) as {
        current_user_id?: string | null;
        message?: string;
        redirect_to?: string;
      };

      if (response.status === 409 && body.current_user_id !== undefined) {
        setSubmitting(false);
        setReplaceUserId(body.current_user_id);
        return;
      }
      if (!response.ok) {
        setSubmitting(false);
        setReplaceUserId(undefined);
        setError(body.message ?? "Link de acesso inválido ou expirado.");
        return;
      }

      // Start with fresh server state for the new identity. Keep controls
      // locked until the browser replaces the confirmation page.
      window.location.replace(body.redirect_to || "/");
    } catch {
      setError("Não foi possível confirmar o acesso.");
      setSubmitting(false);
    }
  }

  return (
    <form method="post" className="auth-form" onSubmit={handleSubmit}>
      <noscript>Ative o JavaScript para confirmar seu acesso.</noscript>
      {confirming ? (
        <p className="auth-feedback" role="alert">
          {replaceUserId === null
            ? "A sessão mudou. Quer entrar com"
            : "Já há outra conta aberta neste navegador. Quer sair dela e entrar com"}{" "}
          <strong>{email}</strong>?
        </p>
      ) : requestedEmail ? (
        <p className="auth-feedback">
          Entrar com <strong>{email}</strong>
        </p>
      ) : (
        <div className="auth-field">
          <label className="auth-label" htmlFor="verify-email">
            E-mail que recebeu o link
          </label>
          <input
            id="verify-email"
            className="auth-input"
            type="email"
            required
            autoComplete="email"
            maxLength={254}
            value={typedEmail}
            onChange={(event) => setTypedEmail(event.target.value)}
            disabled={!hydrated || submitting}
          />
        </div>
      )}
      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        className="auth-button"
        disabled={!hydrated || submitting}
      >
        {submitting
          ? "Entrando..."
          : replaceUserId
            ? "Trocar de conta"
            : "Entrar na Aliança"}
      </button>
      {confirming && !submitting ? (
        <Link className="auth-link" href="/" replace>
          {replaceUserId === null ? "Cancelar" : "Manter conta atual"}
        </Link>
      ) : null}

      {error ? (
        <Link className="auth-link" href="/login">
          Solicitar novo link
        </Link>
      ) : null}
    </form>
  );
}
