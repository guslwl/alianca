import { Navigation } from "@/app/components/Navigation";
import { listGoalEvents } from "@/models/goal";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readActor } from "@/app/readActor";
import { Brand } from "@/app/components/Brand";
import { LocalTime } from "@/app/components/LocalTime";
import ui from "@/app/components/ui.module.css";
import { getGroup } from "@/models/group";
import { listGroupCycles } from "@/models/cycle";
import { getCycleMural } from "@/models/mural";
import { Card } from "./Card";
import { Reminder } from "./Interactions";
import styles from "./mural.module.css";

export const metadata = { title: "Mural | Aliança" };
type Params = { quinzena?: string | string[]; historico?: string | string[] };

async function content({ quinzena, historico }: Params) {
  if (
    quinzena !== undefined &&
    (typeof quinzena !== "string" || !/^\d+$/.test(quinzena))
  )
    notFound();
  const actor = await readActor();
  if (!actor) {
    const dest =
      historico === "1"
        ? "/mural?historico=1"
        : quinzena
          ? "/mural?quinzena=" + quinzena
          : "/mural";
    redirect("/login?redirect_to=" + encodeURIComponent(dest));
  }
  if (actor.membership?.status !== "active")
    return (
      <>
        <h1>Mural</h1>
        <p>Conclua sua entrada no grupo para acompanhar as quinzenas.</p>
        <Link href="/grupo">Acessar grupo</Link>
      </>
    );
  const groupId = actor.membership.groupId;
  const [{ cycles }, { group }] = await Promise.all([
    listGroupCycles(actor, groupId),
    getGroup(actor, groupId),
  ]);
  const started = cycles.filter((c) => c.phase !== "scheduled");
  const next = cycles.findLast((c) => c.phase === "scheduled");
  if (historico === "1")
    return (
      <>
        <div className={ui.heading}>
          <Navigation active="mural" />
          <h1>Quinzenas</h1>
          <Link href="/mural">Voltar ao mural</Link>
        </div>
        {started.length === 0 && <p>Ainda não há quinzenas para consultar.</p>}
        {started.map((c) => (
          <Link
            className={styles.history}
            key={c.id}
            href={"/mural?quinzena=" + c.cycle_number}
            prefetch={false}
          >
            <strong>Quinzena {c.cycle_number}</strong>
            <span>
              <LocalTime dayOnly date={c.opens_at} /> a{" "}
              <LocalTime dayOnly date={c.grace_ends_at} />
            </span>
          </Link>
        ))}
      </>
    );
  const selected = quinzena
    ? started.find((c) => String(c.cycle_number) === quinzena)
    : started[0];
  if (!selected) {
    if (quinzena) notFound();
    return (
      <>
        <h1>Mural</h1>
        {next ? (
          <p>
            O primeiro check-in abre em <LocalTime date={next.opens_at} />.
          </p>
        ) : (
          <p>O mural estará disponível quando o grupo começar.</p>
        )}
        <Navigation active="mural" />
      </>
    );
  }
  const [{ cycle, viewer, presence, check_ins }, archives] = await Promise.all([
    getCycleMural(actor, groupId, selected.id),
    listGoalEvents(actor, groupId, selected.cycle_number),
  ]);
  const closed = cycle.phase === "closed";
  const grace = cycle.phase === "grace";
  const readOnly =
    group.status !== "active" || group.ends_at.getTime() <= Date.now();
  const pending = presence.filter((m) => !m.submitted);
  const cards = check_ins.toSorted(
    (a, b) =>
      Number(b.entries.some((e) => e.requested_help)) -
      Number(a.entries.some((e) => e.requested_help)),
  );
  return (
    <>
      <div className={ui.heading}>
        <h1>Quinzena {cycle.cycle_number}</h1>
        <Link href="/mural?historico=1">Histórico</Link>
      </div>
      <div className={ui.stack}>
        <p>
          {closed ? "Encerrada em" : grace ? "Prorrogação até" : "Até"}{" "}
          <LocalTime
            date={closed || grace ? cycle.grace_ends_at : cycle.closes_at}
          />
        </p>
        {selected !== started[0] ? (
          <Link href="/mural" prefetch={false}>
            Voltar à quinzena atual
          </Link>
        ) : (
          closed &&
          next && (
            <p>
              Próximo check-in em <LocalTime date={next.opens_at} />.
            </p>
          )
        )}
        {closed && (
          <strong>
            {presence.length - pending.length} de {presence.length} participaram
          </strong>
        )}
        {!closed && !viewer.eligible && (
          <p>
            Você participa a partir da próxima quinzena. Até lá, pode responder
            aos pedidos de apoio.
          </p>
        )}
        {viewer.can_submit && !readOnly && (
          <>
            {cards.length > 0 && (
              <p>Envie seu check-in para ler os relatos completos.</p>
            )}
            <Link className={ui.primary} prefetch={false} href="/check-in">
              Fazer meu check-in
            </Link>
          </>
        )}
        {viewer.can_edit && !readOnly && (
          <Link href="/check-in" prefetch={false}>
            Editar meu check-in
          </Link>
        )}
        <Navigation active="mural" />
        {archives.map((event) => (
          <p key={event.id}>
            <strong>{event.member_name ?? "Integrante"}</strong> arquivou a meta
            “{event.title}” em <LocalTime date={event.created_at} dayOnly />.
          </p>
        ))}
        {cards.map((card) => (
          <Card
            key={card.id}
            card={card}
            viewerId={viewer.member_id}
            groupId={groupId}
            readOnly={readOnly}
          />
        ))}
        {pending.length > 0 && (
          <section className={styles.pending}>
            <h2>{closed ? "Faltas" : "Ainda falta enviar"}</h2>
            <p>
              {new Intl.ListFormat("pt-BR").format(
                pending.map((m) =>
                  m.member_id === viewer.member_id
                    ? "Você"
                    : (m.name ?? "Integrante"),
                ),
              )}
            </p>
            {!closed &&
              !readOnly &&
              pending.some((m) => m.member_id !== viewer.member_id) && (
                <Reminder />
              )}
          </section>
        )}
      </div>
    </>
  );
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  return (
    <main className={ui.page}>
      <div className={ui.content}>
        <header className={ui.header}>
          <Brand />
        </header>
        {await content(await searchParams)}
      </div>
    </main>
  );
}
