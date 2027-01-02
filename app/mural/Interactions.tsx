"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/app/(auth)/useHydrated";
import ui from "@/app/components/ui.module.css";
import styles from "./mural.module.css";

function useInteraction() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  function send(path: string, data?: object, done?: () => void) {
    if (!hydrated || pending) return;
    setError("");
    start(async () => {
      try {
        const response = await fetch(
          path,
          data
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(data),
              }
            : { method: "DELETE" },
        );
        if (!response.ok) {
          setError(
            (await response.json()).message ?? "Não foi possível salvar.",
          );
          return;
        }
        done?.();
        start(() => router.refresh());
      } catch {
        setError("Verifique sua conexão e tente novamente.");
      }
    });
  }
  return { send, error, disabled: !hydrated || pending };
}

const kinds = { apoio: "Apoio", forca: "Força", olho: "Tô de olho" };
type Kind = keyof typeof kinds;

export function Reactions({
  path,
  reactions,
  readOnly,
}: {
  path: string;
  reactions: { kind: Kind; mine: boolean }[];
  readOnly: boolean;
}) {
  const { send, error, disabled } = useInteraction();
  return (
    <>
      <div className={styles.reactions}>
        {(Object.keys(kinds) as Kind[]).map((kind) => {
          const votes = reactions.filter((r) => r.kind === kind);
          const mine = votes.some((r) => r.mine);
          const url = path + "/reactions";
          if (readOnly)
            return votes.length ? (
              <span key={kind}>
                {kinds[kind]} {votes.length}
              </span>
            ) : null;
          return (
            <button
              key={kind}
              type="button"
              className={ui.textButton}
              disabled={disabled}
              aria-pressed={mine}
              onClick={() =>
                mine ? send(url + "/" + kind) : send(url, { kind })
              }
            >
              {kinds[kind]}
              {votes.length ? " " + votes.length : ""}
            </button>
          );
        })}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function CommentForm({
  path,
  entryId,
}: {
  path: string;
  entryId?: string;
}) {
  const { send, error, disabled } = useInteraction();
  const [body, setBody] = useState("");
  return (
    <form
      className={styles.reply}
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim())
          send(
            path + "/comments",
            { body: body.trim(), check_in_entry_id: entryId },
            () => setBody(""),
          );
      }}
    >
      <label>
        {entryId ? "Resposta ao pedido de apoio" : "Comentário"}
        <textarea
          required
          rows={2}
          maxLength={600}
          disabled={disabled}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button disabled={disabled || !body.trim()} className={ui.textButton}>
        {entryId ? "Enviar resposta" : "Enviar comentário"}
      </button>
    </form>
  );
}

export function Reminder() {
  const hydrated = useHydrated();
  if (!hydrated) return null;
  const text =
    "O check-in da quinzena está aberto. Vamos participar? " +
    window.location.origin +
    "/check-in";
  return (
    <a
      href={"https://wa.me/?text=" + encodeURIComponent(text)}
      target="_blank"
      rel="noopener noreferrer"
    >
      Lembrar o grupo pelo WhatsApp
    </a>
  );
}
