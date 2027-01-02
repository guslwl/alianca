"use client";

import { useState, useEffect, useRef, type ReactNode } from "react";
import { useHydrated } from "@/app/(auth)/useHydrated";
import ui from "@/app/components/ui.module.css";
import styles from "./check.module.css";
import {
  initialAnswers,
  labels,
  problem,
  payload,
  type FormData,
  type Answer,
  type Goal,
} from "./answers";

export function LocalTime({
  date,
  dayOnly = false,
}: {
  date: Date;
  dayOnly?: boolean;
}) {
  const hydrated = useHydrated();
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString("pt-BR", {
        dateStyle: "long",
        timeStyle: dayOnly ? undefined : "short",
        timeZone: hydrated ? undefined : "UTC",
      })}
      {!hydrated && !dayOnly ? " UTC" : ""}
    </time>
  );
}

function Reminder({ groupId }: { groupId: string }) {
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(
          "/api/v1/groups/" + groupId + "/capsule?reveal_hope_note=true",
          { signal: controller.signal, cache: "no-store" },
        );
        if (!response.ok) throw new Error();
        const data = await response.json();
        setNote(data.capsule.hope_note);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [groupId]);
  if (failed)
    return <p role="alert">Não foi possível carregar sua nota de esperança.</p>;
  return (
    note && (
      <aside className={styles.memo}>
        <strong>Nota de esperança, só você vê</strong>
        <div>{note}</div>
      </aside>
    )
  );
}

function Measurement({
  goal,
  cycleId,
  answer,
  change,
}: {
  goal: Goal;
  cycleId: string;
  answer: Answer;
  change: (patch: Partial<Answer>) => void;
}) {
  if (goal.measurement_type === "numeric") {
    const before = goal.current_value ?? goal.baseline_value;
    return (
      <label>
        Valor atual em {goal.unit}
        {answer.status === "stuck" ? " (opcional)" : ""}
        <span className={ui.hint}>
          Anterior: {before?.toLocaleString("pt-BR")} de{" "}
          {goal.target_value?.toLocaleString("pt-BR")} {goal.unit}
        </span>
        <input
          inputMode="decimal"
          value={answer.value}
          onChange={(e) => change({ value: e.target.value })}
        />
      </label>
    );
  }
  return (
    <fieldset>
      <legend>Etapas concluídas</legend>
      {goal.milestones.map((m) => {
        const locked = !!m.completed_at && m.completed_in_cycle_id !== cycleId;
        return (
          <label className={ui.checkbox} key={m.id}>
            <input
              type="checkbox"
              disabled={locked}
              checked={locked || answer.steps.includes(m.id)}
              onChange={(e) =>
                change({
                  steps: e.target.checked
                    ? [...answer.steps, m.id]
                    : answer.steps.filter((id) => id !== m.id),
                })
              }
            />
            {m.title}
          </label>
        );
      })}
    </fieldset>
  );
}

function Editor({
  form,
  goal,
  answer: a,
  change,
}: {
  form: FormData;
  goal: Goal;
  answer: Answer;
  change: (patch: Partial<Answer>) => void;
}) {
  const commitment = goal.previous_commitment;
  const used = form.check_in?.entries.some(
    (e) => e.goal_id === goal.id && e.status === "breather",
  );
  const available = goal.passes_remaining + Number(!!used);
  return (
    <>
      {commitment && (
        <aside className={styles.memo}>
          <strong>
            Prometido em <LocalTime date={commitment.submitted_at} dayOnly />
          </strong>
          <div>{commitment.text}</div>
        </aside>
      )}
      <div
        className={styles.choices}
        role="group"
        aria-label="Como foi a quinzena?"
      >
        {(Object.keys(labels) as Array<keyof typeof labels>).map((status) => (
          <button
            type="button"
            key={status}
            aria-pressed={a.status === status}
            disabled={status === "breather" && !available}
            onClick={() => change({ status })}
          >
            {labels[status]}
          </button>
        ))}
      </div>
      {!available && <p>Você já usou os três passes de respiro desta meta.</p>}
      {a.status === "breather" ? (
        <div className={styles.memo}>
          <strong>Passe de respiro</strong>
          <p>
            O grupo verá que você usou um passe nesta meta. Saldo após o envio:{" "}
            {available - 1} de 3.
          </p>
        </div>
      ) : (
        a.status && (
          <>
            {a.status === "stuck" && form.has_hope_note && (
              <Reminder groupId={form.cycle.group_id} />
            )}
            <Measurement
              goal={goal}
              cycleId={form.cycle.id}
              answer={a}
              change={change}
            />
            <label>
              {a.status === "stuck"
                ? "O que travou?"
                : a.status === "completed"
                  ? "Como foi concluir esta meta?"
                  : "Nesta quinzena"}
              <textarea
                rows={3}
                maxLength={2000}
                value={a.past}
                onChange={(e) => change({ past: e.target.value })}
              />
            </label>
            {a.status === "completed" ? (
              <p>Ao enviar, esta meta sai da lista de metas ativas.</p>
            ) : (
              <label>
                {a.status === "stuck"
                  ? "Próximo passo (opcional)"
                  : "Próximo compromisso"}
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={a.next}
                  onChange={(e) => change({ next: e.target.value })}
                />
              </label>
            )}
            {a.status === "stuck" && (
              <div>
                <label className={ui.checkbox}>
                  <input
                    type="checkbox"
                    checked={a.help}
                    onChange={(e) => change({ help: e.target.checked })}
                  />
                  Pedir apoio ao grupo
                </label>
                <p className={ui.hint}>
                  O grupo recebe um e-mail e pode ler esta resposta antes de
                  enviar o próprio check-in.
                </p>
              </div>
            )}
          </>
        )
      )}
    </>
  );
}

export function CheckIn({
  form,
  children,
}: {
  form: FormData;
  children: ReactNode;
}) {
  const { cycle, goals, check_in: sent } = form;
  const [answers, setAnswers] = useState(() => initialAnswers(form));
  const [index, setIndex] = useState<number | null>(sent ? null : 0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const hydrated = useHydrated();
  if (!goals.length || (!form.can_submit && !form.can_edit)) return children;
  if (index === null)
    return (
      <>
        {children}
        <button disabled={!hydrated} onClick={() => setIndex(0)}>
          Editar check-in
        </button>
      </>
    );
  const issues = goals.map((goal, i) => problem(goal, answers[i]));
  const count = issues.filter((issue) => !issue).length;
  const review = index === goals.length;
  const goal = goals[index];
  function show(i: number) {
    setError("");
    setIndex(i);
    requestAnimationFrame(() => heading.current?.focus());
  }
  async function send() {
    if (pending || count !== goals.length) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch(
        "/api/v1/groups/" +
          cycle.group_id +
          "/cycles/" +
          cycle.id +
          "/check-in",
        {
          method: sent ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entries: goals.map((g, i) => payload(g, answers[i])),
          }),
        },
      );
      if (response.ok) {
        window.location.reload();
        return;
      }
      setError(
        (await response.json()).message ??
          "Não foi possível salvar o check-in.",
      );
    } catch {
      setError("Verifique sua conexão e tente novamente.");
    }
    setPending(false);
  }
  return (
    <div className={ui.stack}>
      <noscript>Ative o JavaScript para responder.</noscript>
      <div>
        <span className={ui.hint}>
          {count} de {goals.length}{" "}
          {goals.length === 1 ? "meta respondida" : "metas respondidas"}
        </span>
        <progress
          aria-label="Metas respondidas"
          max={goals.length}
          value={count}
        />
      </div>
      <div>
        {goal?.is_anchor && <span className={ui.label}>Meta âncora</span>}
        <h2 ref={heading} tabIndex={-1}>
          {review ? "Revisar check-in" : goal.title}
        </h2>
      </div>
      {!review && (
        <Editor
          key={goal.id}
          form={form}
          goal={goal}
          answer={answers[index]}
          change={(patch) => {
            setError("");
            setAnswers(
              answers.map((a, i) => (i === index ? { ...a, ...patch } : a)),
            );
          }}
        />
      )}
      {goals.map((g, i) => {
        if (i === index) return null;
        const a = answers[i];
        return (
          <div className={styles.row} key={g.id}>
            <button
              disabled={pending}
              className={ui.textButton}
              onClick={() => show(i)}
            >
              <span>{g.title}</span>
              <span>
                {issues[i]
                  ? "Responder"
                  : review
                    ? "Editar"
                    : a.status && labels[a.status]}
              </span>
            </button>
            {review && a.status && (
              <>
                <strong>{labels[a.status]}</strong>
                {a.status !== "breather" && (
                  <>
                    {a.value && (
                      <p>
                        {a.value} {g.unit}
                      </p>
                    )}
                    {g.milestones
                      .filter((m) => a.steps.includes(m.id))
                      .map((m) => (
                        <p key={m.id}>{m.title}</p>
                      ))}
                    <p>{a.past}</p>
                    {a.status !== "completed" && a.next.trim() && (
                      <p>Próximo compromisso: {a.next}</p>
                    )}
                    {a.status === "stuck" && a.help && (
                      <strong>Pedido de apoio ao grupo</strong>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        );
      })}
      {review && (
        <p>
          O grupo verá suas respostas. Suas notas pessoais e de esperança ficam
          privadas.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {review ? (
        <button disabled={pending} onClick={send}>
          {pending
            ? "Salvando…"
            : sent
              ? "Salvar alterações"
              : "Enviar check-in"}
        </button>
      ) : (
        <button
          disabled={!hydrated}
          onClick={() => {
            if (issues[index]) {
              setError(issues[index]);
              return;
            }
            const next = issues.findIndex(Boolean);
            show(next === -1 ? goals.length : next);
          }}
        >
          {count === goals.length || goals.length === 1
            ? "Revisar check-in"
            : "Próxima meta"}
        </button>
      )}
      {sent && (
        <button
          disabled={pending}
          className={ui.textButton}
          onClick={() => {
            setAnswers(initialAnswers(form));
            setIndex(null);
            setError("");
          }}
        >
          Cancelar edição
        </button>
      )}
    </div>
  );
}
