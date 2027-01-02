import { Navigation } from "@/app/components/Navigation";
import { GoalHistory } from "@/app/components/GoalHistory";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readActor } from "@/app/readActor";
import { getGoalsWithGroup, listGoalEvents } from "@/models/goal";
import GoalForm from "./GoalForm";
import styles from "../components/ui.module.css";

export const metadata = { title: "Minhas metas | Aliança" };

type Goal = Extract<
  Awaited<ReturnType<typeof getGoalsWithGroup>>["goals"][number],
  { private_notes: unknown }
>;
const number = new Intl.NumberFormat("pt-BR");

function GoalSummary({ goal, timezone }: { goal: Goal; timezone: string }) {
  const steps = goal.measurement_type === "milestones";
  const done = goal.milestones.filter((step) => step.completed_at).length;
  const next = goal.milestones.find((step) => !step.completed_at);
  const start = goal.baseline_value ?? 0;
  const current = steps ? done : (goal.current_value ?? start);
  const target = steps ? goal.milestones.length : (goal.target_value ?? 0);
  const fraction = steps ? done / target : (current - start) / (target - start);
  const amount =
    goal.direction === "decrease"
      ? `${number.format(current)} ${goal.unit} para ${number.format(target)} ${goal.unit}`
      : `${number.format(current)} de ${number.format(target)} ${steps ? "etapas" : goal.unit}`;
  return (
    <summary>
      {goal.is_anchor && <span className={styles.label}>Meta âncora</span>}
      <span className={styles.title}>{goal.title}</span>
      <span className={styles.amount}>{amount}</span>
      <progress
        aria-label={`Progresso de ${goal.title}`}
        value={
          Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0
        }
        max={1}
      />
      <span className={styles.meta}>
        <time dateTime={goal.deadline_at.toISOString()}>
          Até{" "}
          {goal.deadline_at.toLocaleDateString("pt-BR", {
            day: "numeric",
            month: "short",
            timeZone: timezone,
          })}
        </time>
        <span>{goal.passes_remaining} de 3 passes de respiro</span>
      </span>
      {next && <span className={styles.hint}>Próxima etapa: {next.title}</span>}
      {goal.direction === "decrease" && (
        <span className={styles.hint}>
          Comecei com {number.format(start)} {goal.unit}
        </span>
      )}
    </summary>
  );
}

export default async function GoalsPage({
  searchParams,
}: {
  searchParams: Promise<{ nova?: string }>;
}) {
  const actor = await readActor();
  if (!actor) redirect("/login?redirect_to=/metas");
  const member = actor.membership;
  if (member?.status !== "active")
    return (
      <main className={styles.page}>
        <section className={styles.content}>
          <h1>Minhas metas</h1>
          <p>
            {member?.status === "preparing"
              ? "Conclua sua entrada no grupo para acessar as metas."
              : "Você ainda não participa de um grupo. Abra o convite enviado pela pessoa responsável."}
          </p>
          <Link href="/grupo">Acessar grupo</Link>
        </section>
      </main>
    );
  const [{ group, goals, ended }, params, events] = await Promise.all([
    getGoalsWithGroup(actor, member.groupId, member.id),
    searchParams,
    listGoalEvents(actor, member.groupId, "self"),
  ]);
  const active = goals.filter(
    (goal): goal is Goal => "private_notes" in goal && goal.status === "active",
  );
  const past = goals.filter(
    (goal): goal is Goal => "private_notes" in goal && goal.status !== "active",
  );
  const maxDate = group.ends_at.toLocaleDateString("sv-SE", {
    timeZone: group.timezone,
  });
  const canCreate = active.length < 5 && !ended;
  const hasAnchor = active.some((goal) => goal.is_anchor);
  const create = params.nova === "1" && canCreate;
  const initials = actor.user.name
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return (
    <main className={styles.page}>
      <div className={styles.content}>
        <header className={styles.header}>
          <Link href="/grupo" aria-label="Voltar ao grupo">
            <svg
              aria-hidden="true"
              width="38"
              height="28"
              viewBox="0 0 52 36"
              fill="none"
              strokeWidth="3"
            >
              <circle cx="18" cy="18" r="15" stroke="var(--danger)" />
              <circle cx="34" cy="18" r="15" stroke="currentColor" />
            </svg>
          </Link>
          <Link href="/grupo">{group.name}</Link>
          <Navigation active="metas" />
          <span className={styles.avatar}>{initials}</span>
        </header>
        <div className={styles.heading}>
          <h1>{create ? "Nova meta" : "Minhas metas"}</h1>
          {canCreate && (
            <Link href={create ? "/metas" : "/metas?nova=1"}>
              {create ? "Cancelar" : "Nova meta"}
            </Link>
          )}
        </div>
        {create ? (
          <GoalForm groupId={group.id} maxDate={maxDate} anchor={!hasAnchor} />
        ) : (
          <>
            {ended ? (
              <p>
                O grupo encerrou. Suas metas estão disponíveis para leitura.
              </p>
            ) : (
              active.length === 5 && (
                <p>
                  Você tem cinco metas ativas. Conclua ou arquive uma secundária
                  para abrir uma vaga.
                </p>
              )
            )}
            {!active.length && <p>Você não tem metas ativas.</p>}
            {active.map((goal) => (
              <details
                key={goal.id}
                className={goal.is_anchor ? styles.anchor : styles.secondary}
              >
                <GoalSummary goal={goal} timezone={group.timezone} />
                {goal.milestones.length > 0 && (
                  <ol>
                    {goal.milestones.map((step) => (
                      <li key={step.id}>
                        {step.completed_at ? <s>{step.title}</s> : step.title}
                      </li>
                    ))}
                  </ol>
                )}
                <GoalHistory
                  events={events.filter((e) => e.goal_id === goal.id)}
                />
                {!ended && (
                  <GoalForm
                    groupId={group.id}
                    goal={{
                      id: goal.id,
                      title: goal.title,
                      unit: goal.unit,
                      maxDate,
                      deadline: goal.deadline_at.toLocaleDateString("sv-SE", {
                        timeZone: group.timezone,
                      }),
                      canEdit: !goal.is_anchor || group.status === "draft",
                      canArchive: !goal.is_anchor && active.length > 1,
                      canPromote: !hasAnchor,
                      why: goal.why_context,
                      shared: goal.why_is_public,
                      notes: goal.private_notes,
                    }}
                  />
                )}
              </details>
            ))}
            {past.length > 0 && (
              <>
                <h2>Concluídas e arquivadas</h2>
                {past.map((goal) => (
                  <details key={goal.id}>
                    <summary>
                      <span className={styles.title}>{goal.title}</span>
                      <span className={styles.hint}>
                        {goal.status === "completed"
                          ? "Concluída"
                          : "Arquivada"}
                      </span>
                    </summary>
                    {goal.measurement_type === "numeric" ? (
                      <p>
                        {goal.current_value?.toLocaleString("pt-BR")} de{" "}
                        {goal.target_value?.toLocaleString("pt-BR")} {goal.unit}
                      </p>
                    ) : (
                      <ol>
                        {goal.milestones.map((step) => (
                          <li key={step.id}>
                            {step.completed_at ? (
                              <s>{step.title}</s>
                            ) : (
                              step.title
                            )}
                          </li>
                        ))}
                      </ol>
                    )}
                    {goal.why_context && <p>Motivo: {goal.why_context}</p>}
                    {goal.private_notes && (
                      <p>Notas pessoais: {goal.private_notes}</p>
                    )}
                    <GoalHistory
                      events={events.filter((e) => e.goal_id === goal.id)}
                    />
                  </details>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
