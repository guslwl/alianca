"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useHydrated } from "../(auth)/useHydrated";
import styles from "../components/ui.module.css";
import { GoalFields, readGoal, goalError } from "./GoalFields";

type Props = { groupId: string } & (
  | {
      goal: {
        id: string;
        title: string;
        unit: string | null;
        deadline: string;
        maxDate: string;
        canEdit: boolean;
        canArchive: boolean;
        canPromote: boolean;
        why: string | null;
        shared: boolean;
        notes: string | null;
      };
    }
  | { goal?: undefined; maxDate: string; anchor: boolean }
);

export default function GoalForm(props: Props) {
  const { goal, groupId } = props;
  const router = useRouter();
  const hydrated = useHydrated();

  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [action, setAction] = useState<"archive" | "promote" | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending) return;
    const data = new FormData(event.currentTarget);
    setError("");
    setSaved(false);
    const input = readGoal(data);
    const issue = goal
      ? input.why_is_public && !input.why_context
        ? "Escreva o motivo ou desmarque o compartilhamento."
        : undefined
      : goalError(input);
    if (!action && issue) {
      setError(issue);
      return;
    }
    const body =
      action === "archive"
        ? { status: "archived" }
        : action === "promote"
          ? { is_anchor: true }
          : goal
            ? {
                ...(goal.canEdit && input.title !== goal.title
                  ? { title: input.title }
                  : {}),
                ...(goal.canEdit &&
                goal.unit !== null &&
                "unit" in input &&
                input.unit !== goal.unit
                  ? { unit: input.unit }
                  : {}),
                ...(goal.canEdit && input.deadline_at !== goal.deadline
                  ? { deadline_at: input.deadline_at }
                  : {}),
                why_context: input.why_context ?? null,
                why_is_public: input.why_is_public,
                private_notes: input.private_notes ?? null,
              }
            : { ...input, is_anchor: props.anchor };
    setPending(true);
    try {
      const response = await fetch(
        `/api/v1/groups/${groupId}/goals${goal ? "/" + goal.id : ""}`,
        {
          method: goal ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) {
        setPending(false);
        const problem = await response.json();
        setError(problem.message || "Não foi possível salvar a meta.");
        return;
      }
      if (!goal || action) {
        window.location.replace("/metas");
        return;
      }
      setSaved(true);
      setPending(false);
      router.refresh();
    } catch {
      setError(
        "Não foi possível salvar. Verifique sua conexão e tente novamente.",
      );
      setPending(false);
    }
  }
  return (
    <form
      method="post"
      onSubmit={submit}
      onChange={() => {
        setSaved(false);
        setError("");
      }}
    >
      <fieldset disabled={!hydrated || pending}>
        <fieldset
          className={styles.fields}
          hidden={!!action}
          disabled={!!action}
        >
          {goal?.canEdit && (
            <>
              <label>
                Objetivo
                <input
                  required
                  minLength={3}
                  maxLength={140}
                  name="title"
                  defaultValue={goal.title}
                />
              </label>
              {goal.unit !== null && (
                <label>
                  Unidade
                  <input
                    name="unit"
                    maxLength={40}
                    required
                    defaultValue={goal.unit}
                  />
                </label>
              )}
              <label>
                Prazo
                <input
                  type="date"
                  name="deadline"
                  required
                  max={goal.maxDate}
                  defaultValue={goal.deadline}
                />
              </label>
              <p className={styles.hint}>
                Mudanças no objetivo, na unidade ou no prazo ficam no histórico
                do grupo.
              </p>
            </>
          )}
          <GoalFields {...props} />{" "}
        </fieldset>
        {action && (
          <p role="status">
            {action === "archive"
              ? "O grupo verá o arquivamento no mural. Arquivar esta meta?"
              : "Esta meta ficará em destaque e não poderá ser arquivada enquanto for a âncora."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">Alterações salvas.</p>}
        <button type="submit">
          {pending
            ? "Salvando…"
            : action === "archive"
              ? "Confirmar arquivamento"
              : action === "promote"
                ? "Confirmar meta âncora"
                : goal
                  ? "Salvar alterações"
                  : "Criar meta"}
        </button>
        {action ? (
          <button
            className={styles.textButton}
            type="button"
            onClick={() => {
              setAction(null);
              setError("");
            }}
          >
            Cancelar
          </button>
        ) : (
          <>
            {goal?.canPromote && (
              <button
                className={styles.textButton}
                type="button"
                onClick={() => {
                  setSaved(false);
                  setError("");
                  setAction("promote");
                }}
              >
                Tornar meta âncora
              </button>
            )}
            {goal?.canArchive && (
              <button
                className={styles.textButton}
                type="button"
                onClick={() => {
                  setSaved(false);
                  setError("");
                  setAction("archive");
                }}
              >
                Arquivar meta
              </button>
            )}
          </>
        )}
      </fieldset>
      <noscript>Ative o JavaScript para salvar a meta.</noscript>
    </form>
  );
}
