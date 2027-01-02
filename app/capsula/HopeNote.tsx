"use client";

import { useState } from "react";
import { useHydrated } from "@/app/(auth)/useHydrated";
import ui from "@/app/components/ui.module.css";

export default function HopeNote({
  groupId,
  hasNote,
}: {
  groupId: string;
  hasNote: boolean;
}) {
  const hydrated = useHydrated();
  const [exists, setExists] = useState(hasNote);
  const [draft, setDraft] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const path = "/api/v1/groups/" + groupId + "/capsule";

  function close() {
    setDraft(null);
    setRemoving(false);
    setError("");
    setStatus("");
  }

  async function edit(action: "open" | "save" | "delete") {
    if (pending) return;
    setStatus("");
    setError("");
    if (action === "open" && !exists) {
      setDraft("");
      return;
    }
    setPending(true);
    try {
      const response =
        action === "open"
          ? await fetch(path + "?reveal_hope_note=true", { cache: "no-store" })
          : await fetch(path, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                hope_note: action === "delete" ? null : draft?.trim(),
              }),
            });
      const data = await response.json();
      if (!response.ok) {
        setError(
          data.message ?? "Não foi possível acessar a nota. Atualize a página.",
        );
      } else if (action === "open") {
        if (data.capsule.letter_unlocked || !("hope_note" in data.capsule)) {
          window.location.reload();
          return;
        }
        setExists(data.capsule.has_hope_note);
        setDraft(data.capsule.hope_note ?? "");
      } else {
        close();
        setExists(data.has_hope_note);
        setStatus(data.has_hope_note ? "Nota salva." : "Nota apagada.");
      }
    } catch {
      setError("Verifique sua conexão e tente novamente.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className={ui.stack}>
      <h2>Nota de esperança</h2>
      {draft === null ? (
        <>
          <p>Um recado só para você, para reler quando se sentir travado.</p>
          <button disabled={!hydrated || pending} onClick={() => edit("open")}>
            {pending
              ? "Abrindo…"
              : exists
                ? "Revelar para editar"
                : "Escrever nota de esperança"}
          </button>
        </>
      ) : removing ? (
        <>
          <p>Apagar sua nota de esperança? Essa ação é permanente.</p>
          <button disabled={pending} onClick={() => edit("delete")}>
            Confirmar exclusão
          </button>
          <button
            className={ui.textButton}
            disabled={pending}
            onClick={() => {
              setRemoving(false);
              setError("");
            }}
          >
            Voltar
          </button>
        </>
      ) : (
        <form
          className={ui.stack}
          onSubmit={(event) => {
            event.preventDefault();
            void edit("save");
          }}
        >
          <label>
            Seu recado
            <textarea
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={5}
              maxLength={2000}
              required
              disabled={pending}
            />
          </label>
          <button disabled={pending || !draft.trim()}>
            {pending ? "Salvando…" : "Salvar nota"}
          </button>
          <div className={ui.numbers}>
            <button
              type="button"
              className={ui.textButton}
              disabled={pending}
              onClick={close}
            >
              Cancelar
            </button>
            {exists && (
              <button
                type="button"
                className={ui.textButton}
                disabled={pending}
                onClick={() => {
                  setRemoving(true);
                  setError("");
                }}
              >
                Apagar nota
              </button>
            )}
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </section>
  );
}
