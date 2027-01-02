import { Navigation } from "@/app/components/Navigation";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readActor } from "@/app/readActor";
import { Brand } from "@/app/components/Brand";
import ui from "@/app/components/ui.module.css";
import { getCapsule, listOwnCapsules } from "@/models/capsule";
import HopeNote from "./HopeNote";
import styles from "./capsule.module.css";

export const metadata = {
  title: "Cápsula do tempo | Aliança",
  referrer: "no-referrer",
};

function Envelope() {
  return (
    <svg
      aria-hidden="true"
      className={styles.envelope}
      viewBox="0 0 310 154"
      fill="none"
    >
      <rect
        x="1"
        y="1"
        width="308"
        height="152"
        rx="9"
        fill="var(--subtle)"
        stroke="var(--line)"
      />
      <path
        d="M4 150 133 72h44l129 78"
        stroke="var(--control)"
        strokeOpacity=".55"
      />
      <path
        d="M2 8Q2 1 10 1H300Q308 1 308 8L165 91Q155 97 145 91Z"
        stroke="var(--line)"
        fill="var(--surface)"
      />
      <circle cx="155" cy="85" r="24" fill="var(--danger)" />
      <g stroke="var(--paper)" strokeWidth="1.7">
        <circle cx="150" cy="85" r="9" />
        <circle cx="160" cy="85" r="9" />
      </g>
    </svg>
  );
}

export default async function CapsulePage({
  searchParams,
}: {
  searchParams: Promise<{ grupo?: string | string[] }>;
}) {
  const [actor, { grupo }] = await Promise.all([readActor(), searchParams]);
  if (Array.isArray(grupo)) notFound();
  if (!actor) {
    const dest = grupo
      ? "/capsula?grupo=" + encodeURIComponent(grupo)
      : "/capsula";
    redirect("/login?redirect_to=" + encodeURIComponent(dest));
  }
  const groups = await listOwnCapsules(actor);
  const group =
    grupo === undefined ? groups[0] : groups.find((g) => g.id === grupo);
  if (grupo !== undefined && !group) notFound();
  const capsule = group && (await getCapsule(actor, group.id)).capsule;
  const editable =
    actor.membership?.status === "active" &&
    actor.membership.groupId === group?.id;

  return (
    <main className={ui.page}>
      <div className={ui.content}>
        <header className={ui.header}>
          <Brand />
          {actor.membership?.status !== "active" && (
            <Link href="/grupo">Grupo</Link>
          )}
        </header>
        <h1>Cápsula do tempo</h1>
        {group && capsule ? (
          <>
            <p>{group.name}</p>
            <section className={styles.letter}>
              {!capsule.letter_unlocked && <Envelope />}
              <h2>
                {capsule.letter_unlocked
                  ? "Carta para o meu eu do futuro"
                  : "Carta lacrada"}
              </h2>
              <p className={ui.hint}>
                Lacrada em{" "}
                <time dateTime={capsule.letter_sealed_at.toISOString()}>
                  {capsule.letter_sealed_at.toLocaleDateString("pt-BR", {
                    timeZone: group.timezone,
                    dateStyle: "long",
                  })}
                </time>
              </p>
              {capsule.letter_unlocked ? (
                <div className={styles.writing}>{capsule.letter_content}</div>
              ) : (
                <p>
                  Só você poderá ler esta carta a partir de{" "}
                  <time dateTime={capsule.ends_at.toISOString()}>
                    {capsule.ends_at.toLocaleString("pt-BR", {
                      timeZone: group.timezone,
                      dateStyle: "long",
                      timeStyle: "short",
                    })}
                  </time>{" "}
                  ({group.timezone}).
                </p>
              )}
            </section>
            {capsule.letter_unlocked
              ? capsule.hope_note && (
                  <section>
                    <h2>Nota de esperança</h2>
                    <div className={styles.writing}>{capsule.hope_note}</div>
                  </section>
                )
              : editable && (
                  <HopeNote
                    key={group.id}
                    groupId={group.id}
                    hasNote={capsule.has_hope_note}
                  />
                )}
            {groups.length > 1 && (
              <nav aria-label="Outras cápsulas" className={ui.stack}>
                <h2>Outras cápsulas</h2>
                {groups
                  .filter((g) => g.id !== group.id)
                  .map((g) => (
                    <Link
                      key={g.id}
                      href={"/capsula?grupo=" + g.id}
                      prefetch={false}
                    >
                      {g.name}
                    </Link>
                  ))}
              </nav>
            )}
          </>
        ) : (
          <>
            <p>
              Você ainda não lacrou uma carta. Escreva a sua durante a
              preparação do grupo.
            </p>
            <Link href="/grupo">Acessar grupo</Link>
          </>
        )}
      </div>
      {actor.membership?.status === "active" && <Navigation active="capsula" />}
    </main>
  );
}
