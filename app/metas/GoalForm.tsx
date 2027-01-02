"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useHydrated } from "../(auth)/useHydrated";
import styles from "./metas.module.css";

type Props = { groupId: string } & (
  | {
      goal: {
        id: string;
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
  const [mode, setMode] = useState("increase");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [action, setAction] = useState<"archive" | "promote" | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const why = value("why");
    const notes = value("notes");
    const shared = data.has("shared");
    setError("");
    setSaved(false);
    if (!action && shared && !why) {
      setError("Escreva o motivo ou desmarque o compartilhamento.");
      return;
    }
    const body =
      action === "archive"
        ? { status: "archived" }
        : action === "promote"
          ? { is_anchor: true }
          : goal
            ? {
                why_context: why || null,
                why_is_public: shared,
                private_notes: notes || null,
              }
            : {
                title: value("title"),
                deadline_at: value("deadline"),
                is_anchor: props.anchor,
                why_context: why || undefined,
                why_is_public: shared,
                private_notes: notes || undefined,
                ...(mode === "milestones"
                  ? {
                      measurement_type: "milestones",
                      milestones: value("steps")
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }
                  : {
                      measurement_type: "numeric",
                      direction: mode,
                      baseline_value: Number(value("start")),
                      target_value: Number(value("target")),
                      unit: value("unit"),
                    }),
              };
    if (
      "milestones" in body &&
      body.milestones &&
      (body.milestones.length < 2 ||
        body.milestones.length > 10 ||
        body.milestones.some((step) => Array.from(step).length > 140))
    ) {
      setError("Informe de 2 a 10 etapas, cada uma com até 140 caracteres.");
      return;
    }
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
        <div className={styles.fields} hidden={!!action}>
          {!goal && (
            <>
              {props.anchor && <p>Esta será sua meta âncora.</p>}
              <label>
                Objetivo
                <input name="title" minLength={3} maxLength={140} required />
              </label>
              <label>
                Forma de medição
                <select
                  value={mode}
                  onChange={(event) => setMode(event.target.value)}
                >
                  <option value="increase">Aumentar</option>
                  <option value="decrease">Diminuir</option>
                  <option value="milestones">Por etapas</option>
                </select>
              </label>
              {mode === "milestones" ? (
                <label>
                  De 2 a 10 etapas, uma por linha
                  <textarea name="steps" rows={5} required />
                </label>
              ) : (
                <>
                  <div className={styles.numbers}>
                    <label>
                      Valor inicial
                      <input type="number" name="start" step="0.01" required />
                    </label>
                    <label>
                      Alvo
                      <input type="number" name="target" step="0.01" required />
                    </label>
                  </div>
                  <label>
                    Unidade
                    <input
                      name="unit"
                      maxLength={40}
                      required
                      placeholder="livros, horas, km"
                    />
                  </label>
                </>
              )}
              <label>
                Prazo
                <input
                  type="date"
                  name="deadline"
                  defaultValue={props.maxDate}
                  max={props.maxDate}
                  required
                />
              </label>
            </>
          )}
          <label>
            Por que isso importa? (opcional)
            <textarea
              name="why"
              rows={2}
              defaultValue={goal?.why ?? ""}
              maxLength={2000}
            />
          </label>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              name="shared"
              defaultChecked={goal?.shared}
            />
            Compartilhar o motivo com o grupo
          </label>
          <label>
            Notas pessoais, só você vê
            <textarea
              name="notes"
              rows={3}
              defaultValue={goal?.notes ?? ""}
              maxLength={5000}
            />
          </label>
        </div>
        {action && (
          <p role="status">
            {action === "archive"
              ? "Esta meta sairá dos próximos check-ins. Arquivar agora?"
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
