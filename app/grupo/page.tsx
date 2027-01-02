import { pendingDeletion } from "@/models/deletion-request";
import { LocalTime } from "@/app/components/LocalTime";
import { inactiveMembers } from "@/models/group";
import { Navigation } from "@/app/components/Navigation";
import { GoalHistory } from "@/app/components/GoalHistory";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readActor } from "../readActor";
import { Brand } from "../components/Brand";
import styles from "../components/ui.module.css";
import { NotFoundError } from "@/infra/errors";
import { getGroup, previewInvite, type Group } from "@/models/group";
import { getOnboarding } from "@/models/onboarding";
import { listGroupGoals, listGoalEvents } from "@/models/goal";
import type {
  AuthenticatedActor,
  ActorMembership,
} from "@/models/authorization";
import { Action, CreateGroup, InviteLink } from "./Actions";
import Preparation from "./Preparation";
import { Terms } from "./Terms";

export const metadata = { title: "Grupo | Aliança", referrer: "no-referrer" };
function end(group: Group) {
  return group.ends_at.toLocaleString("pt-BR", {
    timeZone: group.timezone,
    dateStyle: "long",
    timeStyle: "short",
  });
}
function leave(member: ActorMembership, draft: boolean) {
  const owner = member.role === "owner";
  return (
    <div className={styles.bottom}>
      {owner && draft && (
        <Action
          path={"groups/" + member.groupId}
          remove
          label="Cancelar grupo"
          confirmation="O grupo será cancelado para todos e o convite deixará de funcionar."
        />
      )}
      <Action
        path={"groups/" + member.groupId + "/membership"}
        remove
        label="Sair do grupo"
        confirmation={
          owner
            ? "Você perderá o acesso ao grupo. Se houver outros integrantes, a responsabilidade será transferida e o convite mudará."
            : "Você perderá o acesso ao mural. Se já lacrou a carta, ainda poderá abri-la na data prevista."
        }
      />
    </div>
  );
}
async function invitation(actor: AuthenticatedActor, code: string) {
  try {
    const { group } = await previewInvite(actor, code);
    return (
      <>
        <h1>{group.name}</h1>
        <p>
          Você recebeu um convite para acompanhar as metas deste grupo a cada
          duas semanas.
        </p>
        <p>
          Encerramento em {end(group)} ({group.timezone}).
        </p>
        <Action primary path={"invites/" + code} label="Entrar no grupo" />
        <Link href="/grupo">Recusar convite</Link>
      </>
    );
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    return (
      <>
        <h1>Convite indisponível</h1>
        <p>Peça um novo link à pessoa responsável pelo grupo.</p>
        <Link href="/grupo">Voltar</Link>
      </>
    );
  }
}
async function content(
  actor: AuthenticatedActor,
  code: string | undefined,
  creating: boolean,
) {
  const member = actor.membership;
  if (!member) {
    if (code !== undefined) return invitation(actor, code);
    if (creating)
      return (
        <>
          <div className={styles.heading}>
            <h1>Criar grupo</h1>
            <Link href="/grupo">Cancelar</Link>
          </div>
          <CreateGroup
            name={actor.user.name}
            zones={["UTC", ...Intl.supportedValuesOf("timeZone")]}
          />
        </>
      );
    return (
      <div className={styles.stack}>
        <h1>Sua primeira aliança</h1>
        <p>Reúna de 2 a 8 pessoas para acompanhar as metas do ano.</p>
        <Link className={styles.primary} href="/grupo?novo=1">
          Criar grupo
        </Link>
        <h2>Recebeu um convite?</h2>
        <p>Abra o link enviado pela pessoa responsável pelo grupo.</p>
      </div>
    );
  }
  const groupId = member.groupId;
  if (member.status === "preparing") {
    const { group, membership, name } = await getOnboarding(actor, groupId);
    return (
      <>
        <p className={styles.groupName}>{group.name}</p>
        <Preparation
          key={membership.id}
          memberId={membership.id}
          name={name}
          groupId={group.id}
          deadline={group.ends_at.toLocaleDateString("sv-SE", {
            timeZone: group.timezone,
          })}
          opens={end(group)}
        />
        {leave(member, group.status === "draft")}
      </>
    );
  }
  const [{ group, members }, { goals }, events, inactive] = await Promise.all([
    getGroup(actor, groupId),
    listGroupGoals(actor, groupId),
    listGoalEvents(actor, groupId, "group"),
    member.role === "owner" ? inactiveMembers(actor, groupId) : null,
  ]);
  const ready = members.filter((m) => m.status === "active").length;
  const draft = group.status === "draft";
  const owner = member.role === "owner";
  const anchors = goals.filter(
    (g) => g.is_anchor && (g.veiled || g.status === "active"),
  );
  return (
    <>
      <div className={styles.heading}>
        <h1>{group.name}</h1>
        <Navigation active="grupo" />
      </div>
      <p>
        {draft
          ? `${ready} de ${members.length} com a preparação concluída`
          : `${members.length} de 8 vagas ocupadas`}
      </p>
      {!draft && (
        <Link href="/check-in" prefetch={false}>
          Meu check-in
        </Link>
      )}
      <ul className={styles.people}>
        {members.map((m) => {
          const shared = goals.filter(
            (g) =>
              g.group_member_id === m.id &&
              !g.veiled &&
              ((g.why_is_public && g.why_context) ||
                events.some((e) => e.goal_id === g.id)),
          );
          const goal = anchors.find((g) => g.group_member_id === m.id);
          return (
            <li key={m.id}>
              <div className={styles.meta}>
                <strong>{m.name || "Integrante em preparação"}</strong>
                {m.role === "owner" && <span>Responsável</span>}
              </div>
              {m.status === "preparing" ? (
                <p>Em preparação</p>
              ) : (
                goal && (
                  <>
                    <p>{goal.title}</p>
                    {!draft && !goal.veiled && (
                      <span>
                        {goal.measurement_type === "milestones"
                          ? `${goal.milestones.filter((s) => s.completed_at).length} de ${goal.milestones.length} etapas`
                          : `${goal.current_value?.toLocaleString("pt-BR")} de ${goal.target_value?.toLocaleString("pt-BR")} ${goal.unit}`}
                      </span>
                    )}
                  </>
                )
              )}
              {shared.length > 0 && (
                <details className={styles.publicGoals}>
                  <summary>Motivos e histórico</summary>
                  {shared.map(
                    (g) =>
                      !g.veiled && (
                        <section key={g.id}>
                          <h2>{g.title}</h2>
                          {g.why_is_public && g.why_context && (
                            <p>{g.why_context}</p>
                          )}
                          <GoalHistory
                            events={events.filter((e) => e.goal_id === g.id)}
                          />
                        </section>
                      ),
                  )}
                </details>
              )}
              {owner && inactive?.includes(m.id) && (
                <>
                  <p>
                    {m.status === "preparing"
                      ? "Preparação pendente há pelo menos sete dias."
                      : "Duas quinzenas consecutivas sem check-in."}
                  </p>
                  <Action
                    path={"groups/" + groupId + "/members/" + m.id}
                    remove
                    label="Arquivar integrante"
                    confirmation={
                      "Arquivar " +
                      (m.name ?? "este integrante") +
                      "? A pessoa perderá o acesso ao grupo, a vaga será liberada e o convite mudará. A carta continuará disponível na data prevista."
                    }
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
      {anchors.some((g) => g.veiled) && (
        <p>Envie seu check-in para ver o progresso das outras pessoas.</p>
      )}
      {draft && (
        <div className={styles.stack}>
          {owner && ready >= 2 ? (
            <Action
              primary
              path={"groups/" + groupId + "/start"}
              label="Iniciar Aliança"
              confirmation="A primeira quinzena começará assim que você confirmar."
            />
          ) : (
            <p>
              {owner
                ? "São necessárias duas pessoas com a preparação concluída para começar."
                : "A pessoa responsável iniciará a Aliança."}
            </p>
          )}
          <a href="/grupo">Atualizar participantes</a>
        </div>
      )}
      {!draft && (
        <p>
          Encerramento em {end(group)} ({group.timezone}).
        </p>
      )}
      {owner && <InviteLink groupId={groupId} />}
      <details>
        <summary>Termo da Aliança</summary>
        <Terms />
      </details>
      {leave(member, draft)}
    </>
  );
}
export default async function GroupPage({
  searchParams,
}: {
  searchParams: Promise<{
    convite?: string | string[];
    novo?: string;
    conta?: string;
  }>;
}) {
  const [actor, params] = await Promise.all([readActor(), searchParams]);
  const code =
    params.convite === undefined
      ? undefined
      : typeof params.convite === "string" && /^[\w-]{43}$/.test(params.convite)
        ? params.convite
        : "";
  if (!actor) {
    const dest =
      code !== undefined
        ? "/grupo?convite=" + code
        : params.novo === "1"
          ? "/grupo?novo=1"
          : "/grupo";
    redirect("/login?redirect_to=" + encodeURIComponent(dest));
  }
  const requested = await pendingDeletion(actor);
  const conflict = code !== undefined && actor.membership;
  return (
    <main className={styles.page}>
      <div className={styles.content}>
        <header className={styles.header}>
          <Brand />
          {actor.membership?.status !== "active" && (
            <Link
              href="/capsula"
              prefetch={false}
              className={styles.textButton}
            >
              Cápsula
            </Link>
          )}
          <Action path="sessions" remove label="Sair da conta" />
        </header>
        <noscript>Ative o JavaScript para participar de um grupo.</noscript>
        {conflict && (
          <p role="alert">
            Você já participa de um grupo. Só é possível participar de um por
            vez.
          </p>
        )}
        {await content(actor, code, params.novo === "1")}
        <details id="conta" open={params.conta === "1"}>
          <summary>Minha conta</summary>
          <p>{actor.user.email}</p>
          {requested ? (
            <>
              <p role="status">
                Exclusão solicitada em <LocalTime date={requested} />. O pedido
                aguarda análise manual.
              </p>
              <Action
                path="user/deletion-request"
                remove
                label="Cancelar solicitação"
                confirmation="Cancelar o pedido de exclusão e manter a conta?"
              />
            </>
          ) : (
            <>
              <p>
                Você pode solicitar a exclusão da conta. A equipe analisará o
                pedido antes de apagar os dados.
              </p>
              <Action
                path="user/deletion-request"
                label="Solicitar exclusão da conta"
                confirmation="Registrar o pedido de exclusão da sua conta, cartas e notas pessoais? Você poderá cancelá-lo enquanto aguarda análise."
              />
            </>
          )}
        </details>
      </div>
    </main>
  );
}
