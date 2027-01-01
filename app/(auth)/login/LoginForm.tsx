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
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setFeedback(null);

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

      setFeedback(
        body.message ?? "Se o e-mail for válido, enviamos um link de acesso.",
      );
      setEmail("");
    } catch {
      setError("Não foi possível enviar o link de acesso.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form method="post" className="auth-form" onSubmit={handleSubmit}>
      <noscript>Ative o JavaScript para solicitar seu link.</noscript>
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

      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p className="auth-feedback" role="status">
          {feedback}
        </p>
      ) : null}

      <button
        type="submit"
        className="auth-button"
        disabled={!hydrated || submitting}
      >
        {submitting ? "Enviando..." : "Enviar link de acesso"}
      </button>
    </form>
  );
}
