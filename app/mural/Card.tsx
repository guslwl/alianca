import type { getCycleMural } from "@/models/mural";
import { labels } from "@/app/check-in/answers";
import { LocalTime } from "@/app/components/LocalTime";
import ui from "@/app/components/ui.module.css";
import styles from "./mural.module.css";
import { CommentForm, Reactions } from "./Interactions";

type CardData = Awaited<ReturnType<typeof getCycleMural>>["check_ins"][number];

function Discussion({
  comments,
  path,
  entryId,
  readOnly,
}: {
  comments: CardData["comments"];
  path: string;
  entryId?: string;
  readOnly: boolean;
}) {
  if (!comments.length && readOnly) return null;
  return (
    <details className={styles.discussion}>
      <summary>
        {readOnly
          ? entryId
            ? "Respostas ao pedido"
            : "Conversa"
          : entryId
            ? "Responder ao pedido de apoio"
            : "Comentar"}
        {comments.length > 0 && (
          <span>
            {comments.length}{" "}
            {comments.length === 1 ? "comentário" : "comentários"}
          </span>
        )}
      </summary>
      {comments.map((c) => (
        <div key={c.id} className={styles.comment}>
          <div className={ui.meta}>
            <strong>{c.member_name ?? "Integrante"}</strong>
            <LocalTime date={c.created_at} />
          </div>
          <p>{c.body}</p>
        </div>
      ))}
      {!readOnly && <CommentForm path={path} entryId={entryId} />}
    </details>
  );
}

export function Card({
  card,
  viewerId,
  groupId,
  readOnly,
}: {
  card: CardData;
  viewerId: string;
  groupId: string;
  readOnly: boolean;
}) {
  const path = "/api/v1/groups/" + groupId + "/check-ins/" + card.id;
  const requests = new Set(
    card.entries
      .filter((e) => e.requested_help && e.status === "stuck")
      .map((e) => e.id),
  );
  const name =
    card.member_id === viewerId ? "Você" : (card.member_name ?? "Integrante");
  return (
    <article className={requests.size ? styles.help : styles.card}>
      <div className={styles.byline}>
        <strong>{name}</strong>
        {requests.size > 0 && <span className={ui.label}>Pediu apoio</span>}
      </div>
      <div className={ui.meta}>
        <LocalTime date={card.submitted_at} />
        {card.submitted_in_grace && <span>Enviado na prorrogação</span>}
        {card.edited_at && <span>Editado</span>}
      </div>
      {card.veiled && !card.entries.length ? (
        <p>Check-in enviado</p>
      ) : (
        <>
          {card.entries.map((entry) => (
            <section key={entry.id} className={styles.entry}>
              <h2>{entry.goal_title}</h2>
              <div className={ui.meta}>
                <span>
                  {entry.status === "breather"
                    ? "Passe de respiro"
                    : labels[entry.status]}
                </span>
                {entry.reported_value !== null && (
                  <strong>
                    {entry.reported_value.toLocaleString("pt-BR")} {entry.unit}
                  </strong>
                )}
              </div>
              {entry.completed_milestones.length > 0 && (
                <ul>
                  {entry.completed_milestones.map((m) => (
                    <li key={m.id}>{m.title}</li>
                  ))}
                </ul>
              )}
              {entry.past_14_days && <p>{entry.past_14_days}</p>}
              {entry.next_14_days && (
                <p>
                  <strong>Próximo compromisso</strong>
                  <br />
                  {entry.next_14_days}
                </p>
              )}
              {requests.has(entry.id) && (
                <Discussion
                  entryId={entry.id}
                  path={path}
                  readOnly={readOnly}
                  comments={card.comments.filter(
                    (c) => c.check_in_entry_id === entry.id,
                  )}
                />
              )}
            </section>
          ))}
          <Reactions
            path={path}
            readOnly={readOnly}
            reactions={card.reactions.map((r) => ({
              kind: r.kind,
              mine: r.member_id === viewerId,
            }))}
          />
          {!card.veiled && (
            <Discussion
              path={path}
              readOnly={readOnly}
              comments={card.comments.filter(
                (c) =>
                  !c.check_in_entry_id || !requests.has(c.check_in_entry_id),
              )}
            />
          )}
        </>
      )}
    </article>
  );
}
