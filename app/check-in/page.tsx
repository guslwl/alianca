import Link from "next/link";
import { redirect } from "next/navigation";
import { readActor } from "@/app/readActor";
import { Brand } from "@/app/components/Brand";
import ui from "@/app/components/ui.module.css";
import { listGroupCycles } from "@/models/cycle";
import { getCheckInForm } from "@/models/checkin";
import { CheckIn } from "./CheckIn";
import { LocalTime } from "@/app/components/LocalTime";
import { labels } from "./answers";

export const metadata = { title: "Meu check-in | Aliança" };

async function content() {
  const actor = await readActor();
  if (!actor) redirect("/login?redirect_to=/check-in");
  const member = actor.membership;
  if (member?.status !== "active")
    return <p>Conclua sua entrada no grupo para fazer o check-in.</p>;
  const { cycles } = await listGroupCycles(actor, member.groupId);
  const current = cycles.find((c) => c.phase === "open" || c.phase === "grace");
  const next = cycles.findLast(
    (c) =>
      c.phase === "scheduled" &&
      c.cycle_number >= (member.firstEligibleCycleNumber ?? 1),
  );
  if (!current && next)
    return (
      <p>
        O próximo check-in abre em <LocalTime date={next.opens_at} />.
      </p>
    );
  const selected = current ?? cycles.find((c) => c.phase === "closed");
  if (!selected)
    return <p>O primeiro check-in será agendado quando o grupo começar.</p>;
  const form = await getCheckInForm(actor, member.groupId, selected.id);
  const { cycle, check_in: sent } = form;
  if (!form.eligible)
    return <p>Você poderá participar a partir da próxima quinzena.</p>;
  const grace = cycle.phase === "grace";
  return (
    <>
      <div className={ui.meta}>
        <span>Quinzena {cycle.cycle_number}</span>
        {cycle.phase === "closed" ? (
          "Encerrada"
        ) : (
          <span>
            {grace ? "Prorrogação até" : "Até"}{" "}
            <LocalTime date={grace ? cycle.grace_ends_at : cycle.closes_at} />
          </span>
        )}
      </div>
      <CheckIn key={cycle.id} form={form}>
        {sent && (
          <section className={ui.stack}>
            <h2>
              {sent.submitted_in_grace
                ? "Check-in enviado na prorrogação"
                : "Check-in enviado"}
            </h2>
            {sent.edited_at && (
              <p>
                Editado em <LocalTime date={sent.edited_at} />
              </p>
            )}
            {sent.entries.map((entry) => (
              <div key={entry.id}>
                <strong>{entry.goal_title}</strong>
                <p>
                  {labels[entry.status]}{" "}
                  {entry.reported_value?.toLocaleString("pt-BR")}{" "}
                  {entry.reported_value !== null &&
                    form.goals.find((g) => g.id === entry.goal_id)?.unit}
                </p>
                {entry.completed_milestones.map((m) => (
                  <p key={m.id}>{m.title}</p>
                ))}
                {entry.past_14_days && <p>{entry.past_14_days}</p>}
                {entry.next_14_days && (
                  <p>Próximo compromisso: {entry.next_14_days}</p>
                )}
                {entry.requested_help && <strong>Apoio solicitado</strong>}
              </div>
            ))}
          </section>
        )}
      </CheckIn>
      {!sent && !form.can_submit && (
        <p>O prazo para enviar o check-in terminou.</p>
      )}
      {form.can_submit && !form.goals.length && (
        <Link href="/metas">Criar uma meta para participar</Link>
      )}
    </>
  );
}

export default async function Page() {
  return (
    <main className={ui.page}>
      <div className={ui.content}>
        <header className={ui.header}>
          <Brand />
          <Link href="/mural" prefetch={false}>
            Mural
          </Link>
        </header>
        <div className={ui.stack}>
          <h1>Meu check-in</h1>
          {await content()}
        </div>
      </div>
    </main>
  );
}
