"use client";

import { useHydrated } from "../useHydrated";
import { useState, type FormEvent } from "react";

interface LoginFormProps {
  redirectTo?: string;
}

export default function LoginForm({ redirectTo }: LoginFormProps) {
  const hydrated = useHydrated();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || submitting) return;
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/v1/magic-links", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          ...(redirectTo ? { redirect_to: redirectTo } : {}),
        }),
      });

      const body = (await response.json()) as {
        message?: string;
      };

      if (!response.ok) {
        setError(body.message ?? "Não foi possível enviar o link de acesso.");
        return;
      }

      setSent(true);
    } catch {
      setError("Não foi possível enviar o link de acesso.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form method="post" className="auth-form" onSubmit={handleSubmit}>
      <noscript>Ative o JavaScript para solicitar seu link.</noscript>
      {!sent && (
        <div className="auth-field">
          <label className="auth-label" htmlFor="login-email">
            E-mail
          </label>
          <input
            id="login-email"
            maxLength={254}
            type="email"
            autoComplete="email"
            required
            className="auth-input"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={!hydrated || submitting}
          />
        </div>
      )}

      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}

      {sent ? (
        <p className="auth-feedback" role="status">
          Se o endereço for válido, enviamos um link para{" "}
          <strong>{email}</strong>. Ele vale por 15 minutos.
        </p>
      ) : null}

      <button
        type="submit"
        className="auth-button"
        disabled={!hydrated || submitting}
      >
        {submitting
          ? "Enviando…"
          : sent
            ? "Reenviar link"
            : "Enviar link de acesso"}
      </button>
      {sent && (
        <button
          type="button"
          disabled={submitting}
          onClick={() => {
            setSent(false);
            setError(null);
          }}
        >
          Usar outro e-mail
        </button>
      )}
    </form>
  );
}
