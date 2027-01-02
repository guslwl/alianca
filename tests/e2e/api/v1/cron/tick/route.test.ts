import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CronTickResult } from "@/models/cron";
import { enqueueOutboxItems } from "@/models/outbox";
import { apiRequest, createStartedGroup, loginUser } from "@/tests/helpers/api";
import { queryTestDatabase } from "@/tests/helpers/database";
import { clearMailbox, listEmails } from "@/tests/helpers/email";
import { getTestEnvironment } from "@/tests/helpers/environment";
import { migrateTestDatabase } from "@/tests/helpers/migrations";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

const GROUP_TZ = "America/Sao_Paulo";

let server: TestServer;
let unconfiguredServer: TestServer;

function getCronSecret(): string {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("Missing test CRON_SECRET.");
  return secret;
}

function tick(baseUrl: string, authorization?: string) {
  const headers = new Headers();
  if (authorization !== undefined) {
    headers.set("Authorization", authorization);
  }
  return fetch(`${baseUrl}/api/v1/cron/tick`, {
    method: "POST",
    headers,
  });
}

function authorizedTick() {
  return tick(server.baseUrl, `Bearer ${getCronSecret()}`);
}

async function expectTickOk(): Promise<CronTickResult> {
  const response = await authorizedTick();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return (await response.json()) as CronTickResult;
}

async function expectTickRan(): Promise<
  Extract<CronTickResult, { skipped: false }>
> {
  const body = await expectTickOk();
  expect(body.skipped).toBe(false);
  if (body.skipped) {
    throw new Error("Expected cron tick to run instead of skipping.");
  }
  return body;
}

const req = (cookie: string, path: string, method = "GET", body?: unknown) =>
  apiRequest(server.baseUrl, cookie, path, method, body);

async function openCycleNow(cycleId: string) {
  await queryTestDatabase(
    `UPDATE check_in_cycles
     SET opens_at = now() - interval '1 hour',
         closes_at = now() + interval '1 day',
         grace_ends_at = now() + interval '2 days'
     WHERE id = $1`,
    [cycleId],
  );
}

async function moveCycleToGrace(cycleId: string) {
  await queryTestDatabase(
    `UPDATE check_in_cycles
     SET opens_at = now() - interval '3 days',
         closes_at = now() - interval '1 hour',
         grace_ends_at = now() + interval '12 hours'
     WHERE id = $1`,
    [cycleId],
  );
}

// daysAgo = 4 puts grace_ends_at 0h-24h ago (safe margin inside STALE_CLOSURE_WINDOW_MS)
// with cycle #2 opening 10 days in the future; daysAgo = 10 tests >48h suppression.
async function moveCycleToPast(
  groupId: string,
  cycleId: string,
  daysAgo = 4,
  endsInDays = 60,
) {
  await queryTestDatabase(
    `UPDATE groups
     SET timezone = $2,
         window_start_hour = 18,
         ends_at = now() + make_interval(days => $3)
     WHERE id = $1`,
    [groupId, GROUP_TZ, endsInDays],
  );
  await queryTestDatabase(
    `WITH base AS (
       SELECT ((statement_timestamp() AT TIME ZONE $2)::date - $3::int) AS open_day
     )
     UPDATE check_in_cycles c
     SET opens_at = (b.open_day + time '18:00') AT TIME ZONE $2,
         closes_at = (b.open_day + 3)::timestamp AT TIME ZONE $2,
         grace_ends_at = (b.open_day + 4)::timestamp AT TIME ZONE $2
     FROM base b
     WHERE c.id = $1`,
    [cycleId, GROUP_TZ, daysAgo],
  );
}

async function onboardMember(
  cookie: string,
  path: string,
  inviteCode: string,
  name: string,
  goalTitle: string,
) {
  const joinRes = await req(cookie, `invites/${inviteCode}`, "POST");
  expect(joinRes.status).toBe(201);
  await joinRes.body?.cancel();

  const form = await (await req(cookie, `${path}/onboarding`)).json();
  const onboarded = await (
    await req(cookie, `${path}/onboarding`, "POST", {
      membership_id: form.membership.id,
      name,
      terms_accepted: true,
      anchor_goal: {
        title: goalTitle,
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 10,
        unit: "itens",
      },
      letter_content: `Quero avançar com constância na meta de ${name}.`,
    })
  ).json();

  return {
    memberId: onboarded.membership.id as string,
    goalId: onboarded.anchor_goal_id as string,
    firstEligibleCycleNumber: onboarded.membership
      .first_eligible_cycle_number as number,
  };
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    hour: map.hour,
    minute: map.minute,
  };
}

describe("POST /api/v1/cron/tick", () => {
  beforeAll(async () => {
    server = await startTestServer();
    unconfiguredServer = await startTestServer("withoutMigrationSecret");
    await migrateTestDatabase(server.baseUrl);
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  beforeEach(async () => {
    await clearMailbox();
    await queryTestDatabase(
      "DELETE FROM notification_outbox; DELETE FROM cron_locks; DELETE FROM groups; DELETE FROM users; DELETE FROM magic_links; DELETE FROM rate_limits;",
    );
  });

  afterAll(async () => {
    await unconfiguredServer?.stop();
    await server?.stop();
  });

  it("returns 503 with no-store on an unconfigured server", async () => {
    const response = await tick(
      unconfiguredServer.baseUrl,
      `Bearer ${getCronSecret()}`,
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "Cron unavailable." });
  });

  it.each([
    undefined,
    "",
    "Basic invalid",
    "Bearer wrong",
    "Bearer " + "x".repeat(64),
  ])(
    "returns 401 with WWW-Authenticate and no-store for invalid authorization (%s)",
    async (authorization) => {
      const response = await tick(server.baseUrl, authorization);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ error: "Unauthorized." });
    },
  );

  it("rejects GET with 405 and accepts authorized POST without an Origin header", async () => {
    const getRes = await fetch(`${server.baseUrl}/api/v1/cron/tick`, {
      method: "GET",
      headers: { Authorization: `Bearer ${getCronSecret()}` },
    });
    expect(getRes.status).toBe(405);
    await getRes.body?.cancel();

    const body = await expectTickOk();
    expect(body).toEqual({
      ok: true,
      skipped: false,
      enqueued: {
        cycle_open: 0,
        cycle_grace: 0,
        cycle_missed_digest: 0,
        cycle_zero_submissions: 0,
      },
      cycles_closed: 0,
      cycles_scheduled: 0,
      cleaned: {
        sessions: 0,
        magic_links: 0,
        rate_limits: 0,
      },
      outbox: {
        claimed: 0,
        sent: 0,
        retried: 0,
        failed: 0,
      },
    });
  });

  it("sends cycle_open only to eligible active members, is idempotent, and suppresses after closes_at", async () => {
    const { path, inviteCode, cycle1 } = await createStartedGroup(
      server.baseUrl,
      { groupName: "Mesa Abertura" },
    );

    const prep = await loginUser(server.baseUrl, "prep");
    await (await req(prep, `invites/${inviteCode}`, "POST")).body?.cancel();

    const leftUser = await loginUser(server.baseUrl, "left-user");
    await onboardMember(leftUser, path, inviteCode, "Lia", "Meta da Lia");
    expect((await req(leftUser, `${path}/membership`, "DELETE")).status).toBe(
      200,
    );

    await openCycleNow(cycle1.id);

    const lateJoiner = await loginUser(server.baseUrl, "late");
    const lateInfo = await onboardMember(
      lateJoiner,
      path,
      inviteCode,
      "Léo",
      "Meta do Léo",
    );
    expect(lateInfo.firstEligibleCycleNumber).toBe(2);

    await clearMailbox();

    const firstBody = await expectTickRan();
    expect(firstBody.enqueued.cycle_open).toBe(2);
    expect(firstBody.outbox.sent).toBe(2);

    const emails = await listEmails();
    expect(emails.map((e) => e.to[0]).sort()).toEqual([
      "ana@example.com",
      "bia@example.com",
    ]);
    for (const msg of emails) {
      expect(msg.subject).toBe("Janela aberta para o check-in da quinzena");
      expect(msg.text).toContain("Mesa Abertura");
    }

    await clearMailbox();
    const secondBody = await expectTickRan();
    expect(secondBody.enqueued.cycle_open).toBe(0);
    expect(secondBody.outbox.claimed).toBe(0);
    expect(await listEmails()).toHaveLength(0);

    await queryTestDatabase("DELETE FROM notification_outbox;");
    await moveCycleToGrace(cycle1.id);

    const afterCloseBody = await expectTickRan();
    expect(afterCloseBody.enqueued.cycle_open).toBe(0);
    expect(afterCloseBody.enqueued.cycle_grace).toBe(2);
    const graceOutbox = await queryTestDatabase<{ event_type: string }>(
      "SELECT event_type FROM notification_outbox;",
    );
    expect(
      graceOutbox.rows.filter((r) => r.event_type === "cycle_open"),
    ).toHaveLength(0);
  }, 25000);

  it("sends cycle_grace only to eligible active members who have not submitted and is idempotent", async () => {
    const { ana, path, cycle1, anaAnchorId } = await createStartedGroup(
      server.baseUrl,
      { groupName: "Mesa Prorrogação" },
    );

    await moveCycleToGrace(cycle1.id);

    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 20,
              past_14_days: "Avancei vinte quilômetros nesta quinzena.",
              next_14_days: "Manter três treinos nas próximas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(201);

    await clearMailbox();

    const firstBody = await expectTickRan();
    expect(firstBody.enqueued.cycle_grace).toBe(1);
    expect(firstBody.outbox.sent).toBe(1);

    const emails = await listEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toEqual(["bia@example.com"]);
    expect(emails[0].subject).toBe("Prorrogação aberta até hoje às 23h59");
    expect(emails[0].text).toContain("Mesa Prorrogação");

    await clearMailbox();
    const secondBody = await expectTickRan();
    expect(secondBody.enqueued.cycle_grace).toBe(0);
    expect(secondBody.outbox.claimed).toBe(0);
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("closes cycle with missed digest to Ana naming Bia & Caio, excludes late joiner, hides goal.title, schedules cycle #2 (+14d local wall-clock), and is idempotent", async () => {
    const anaSecretTitle = "META_SECRETA_ANA_981";
    const biaSecretTitle = "META_SECRETA_BIA_982";
    const caioSecretTitle = "META_SECRETA_CAIO_983";

    const { ana, groupId, path, inviteCode, cycle1, anaAnchorId } =
      await createStartedGroup(server.baseUrl, {
        groupName: "Mesa Fechamento",
        anaAnchor: {
          title: anaSecretTitle,
          measurement_type: "numeric",
          direction: "increase",
          baseline_value: 0,
          target_value: 100,
          unit: "km",
        },
        biaAnchor: {
          title: biaSecretTitle,
          measurement_type: "milestones",
          milestones: ["Um", "Dois"],
        },
      });

    const caio = await loginUser(server.baseUrl, "caio");
    const caioInfo = await onboardMember(
      caio,
      path,
      inviteCode,
      "Caio",
      caioSecretTitle,
    );
    await queryTestDatabase(
      "UPDATE group_members SET first_eligible_cycle_number = 1 WHERE id = $1",
      [caioInfo.memberId],
    );

    await openCycleNow(cycle1.id);

    // Late joiner (first_eligible_cycle_number = 2) must NOT receive cycle #1 missed digest
    const lateUser = await loginUser(server.baseUrl, "late-digest");
    const lateInfo = await onboardMember(
      lateUser,
      path,
      inviteCode,
      "Duda",
      "Meta da Duda",
    );
    expect(lateInfo.firstEligibleCycleNumber).toBe(2);

    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 15,
              past_14_days: "Mantive a rotina firme durante toda a quinzena.",
              next_14_days: "Repetir o mesmo ritmo nos próximos dias.",
            },
          ],
        })
      ).status,
    ).toBe(201);

    await moveCycleToPast(groupId, cycle1.id);
    const updatedC1 = (
      await queryTestDatabase<{ opens_at: Date }>(
        "SELECT opens_at FROM check_in_cycles WHERE id = $1",
        [cycle1.id],
      )
    ).rows[0];

    await clearMailbox();

    const firstBody = await expectTickRan();
    expect(firstBody.cycles_closed).toBe(1);
    expect(firstBody.cycles_scheduled).toBe(1);
    expect(firstBody.enqueued.cycle_missed_digest).toBe(1);
    expect(firstBody.enqueued.cycle_zero_submissions).toBe(0);
    expect(firstBody.outbox.sent).toBe(1);

    const emails = await listEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toEqual(["ana@example.com"]);
    expect(emails[0].subject).toBe("Resumo de presença da quinzena no Aliança");
    expect(emails[0].text).toContain("Bia e Caio não apareceram");
    for (const secretTitle of [
      anaSecretTitle,
      biaSecretTitle,
      caioSecretTitle,
    ]) {
      expect(emails[0].subject).not.toContain(secretTitle);
      expect(emails[0].text).not.toContain(secretTitle);
      expect(emails[0].html).not.toContain(secretTitle);
    }

    const cycles = (
      await queryTestDatabase<{
        cycle_number: number;
        opens_at: Date;
        closed_processed_at: Date | null;
      }>(
        `SELECT cycle_number, opens_at, closed_processed_at
         FROM check_in_cycles
         WHERE group_id = $1
         ORDER BY cycle_number ASC`,
        [groupId],
      )
    ).rows;
    expect(cycles).toHaveLength(2);
    expect(cycles[0].closed_processed_at).not.toBeNull();
    expect(cycles[1].cycle_number).toBe(2);
    expect(cycles[1].closed_processed_at).toBeNull();

    const c1Local = localParts(updatedC1.opens_at, GROUP_TZ);
    const c2Local = localParts(cycles[1].opens_at, GROUP_TZ);
    const expectedDate = new Date(`${c1Local.date}T12:00:00Z`);
    expectedDate.setUTCDate(expectedDate.getUTCDate() + 14);
    expect(c2Local.date).toBe(expectedDate.toISOString().slice(0, 10));
    expect(c2Local.hour).toBe("18");
    expect(c2Local.minute).toBe("00");

    await clearMailbox();
    const secondBody = await expectTickRan();
    expect(secondBody.cycles_closed).toBe(0);
    expect(secondBody.cycles_scheduled).toBe(0);
    expect(secondBody.enqueued.cycle_missed_digest).toBe(0);
    expect(secondBody.outbox.claimed).toBe(0);
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("counts former member submission so zero-submission email is not sent when 0 active members submitted", async () => {
    const { ana, groupId, path, cycle1, anaAnchorId } =
      await createStartedGroup(server.baseUrl, { groupName: "Mesa Saída" });

    await openCycleNow(cycle1.id);
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Enviei meu check-in antes de sair do grupo.",
              next_14_days: "Seguir firme nas próximas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(201);
    expect((await req(ana, `${path}/membership`, "DELETE")).status).toBe(200);

    await moveCycleToPast(groupId, cycle1.id);
    await clearMailbox();

    const body = await expectTickRan();
    expect(body.cycles_closed).toBe(1);
    expect(body.cycles_scheduled).toBe(1);
    expect(body.enqueued.cycle_zero_submissions).toBe(0);
    expect(body.enqueued.cycle_missed_digest).toBe(0);
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("suppresses missed digests and sends collective comeback email when zero members submitted", async () => {
    const { groupId, cycle1 } = await createStartedGroup(server.baseUrl, {
      groupName: "Mesa Retomada",
    });

    await moveCycleToPast(groupId, cycle1.id);
    await clearMailbox();

    const body = await expectTickRan();
    expect(body.cycles_closed).toBe(1);
    expect(body.cycles_scheduled).toBe(1);
    expect(body.enqueued.cycle_missed_digest).toBe(0);
    expect(body.enqueued.cycle_zero_submissions).toBe(2);
    expect(body.outbox.sent).toBe(2);

    const c2 = (
      await queryTestDatabase<{ opens_at: Date }>(
        "SELECT opens_at FROM check_in_cycles WHERE group_id = $1 AND cycle_number = 2",
        [groupId],
      )
    ).rows[0];
    const expectedDayMonth = new Intl.DateTimeFormat("pt-BR", {
      timeZone: GROUP_TZ,
      day: "2-digit",
      month: "2-digit",
    }).format(c2.opens_at);

    const emails = await listEmails();
    expect(emails.map((e) => e.to[0]).sort()).toEqual([
      "ana@example.com",
      "bia@example.com",
    ]);
    for (const msg of emails) {
      expect(msg.subject).toBe("A quinzena fechou no Aliança");
      expect(msg.text).toContain("passou batida para todo mundo desta vez");
      expect(msg.text).toContain(`abre dia ${expectedDayMonth}`);
    }

    const missedRows = await queryTestDatabase(
      "SELECT id FROM notification_outbox WHERE event_type = 'cycle_missed_digest'",
    );
    expect(missedRows.rows).toHaveLength(0);
  }, 25000);

  it("closes cycle without scheduling cycle_number + 1 when next grace_ends_at > ends_at - 48h", async () => {
    const { groupId, cycle1 } = await createStartedGroup(server.baseUrl, {
      groupName: "Mesa Reta Final",
    });

    await moveCycleToPast(groupId, cycle1.id);
    // Set ends_at to next_grace_ends_at + 47h (next_grace_ends_at > ends_at - 48h, while ends_at is future)
    await queryTestDatabase(
      `WITH next_bound AS (
         SELECT (((c.opens_at AT TIME ZONE g.timezone)::date + 18)::timestamp AT TIME ZONE g.timezone) AS next_grace
         FROM check_in_cycles c
         JOIN groups g ON g.id = c.group_id
         WHERE c.id = $1
       )
       UPDATE groups g
       SET ends_at = next_bound.next_grace + interval '47 hours'
       FROM next_bound
       WHERE g.id = $2`,
      [cycle1.id, groupId],
    );

    await clearMailbox();

    const body = await expectTickRan();
    expect(body.cycles_closed).toBe(1);
    expect(body.cycles_scheduled).toBe(0);
    expect(body.enqueued.cycle_zero_submissions).toBe(2);

    const cycles = await queryTestDatabase<{
      cycle_number: number;
      closed_processed_at: Date | null;
    }>(
      "SELECT cycle_number, closed_processed_at FROM check_in_cycles WHERE group_id = $1 ORDER BY cycle_number ASC",
      [groupId],
    );
    expect(cycles.rows).toHaveLength(1);
    expect(cycles.rows[0].closed_processed_at).not.toBeNull();

    const emails = await listEmails();
    expect(emails).toHaveLength(2);
    for (const msg of emails) {
      expect(msg.text).toContain(
        "Não há mais janelas programadas antes do encerramento do grupo.",
      );
    }
  }, 25000);

  it("closes ended and canceled groups without scheduling phantom cycles or sending emails", async () => {
    const { groupId, cycle1 } = await createStartedGroup(server.baseUrl, {
      groupName: "Mesa Encerrada",
    });
    await moveCycleToPast(groupId, cycle1.id);
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 hour' WHERE id = $1",
      [groupId],
    );
    await clearMailbox();

    const endedBody = await expectTickRan();
    expect(
      (
        await queryTestDatabase(
          `SELECT g.status, m.status AS member FROM groups g
       JOIN group_members m ON m.group_id = g.id WHERE g.id = $1`,
          [groupId],
        )
      ).rows,
    ).toEqual(Array(2).fill({ status: "completed", member: "archived" }));
    expect(endedBody.cycles_closed).toBe(1);
    expect(endedBody.cycles_scheduled).toBe(0);
    expect(endedBody.enqueued.cycle_zero_submissions).toBe(0);
    expect(endedBody.enqueued.cycle_missed_digest).toBe(0);

    // Reopen cycle row on a canceled group with future ends_at
    await queryTestDatabase(
      "UPDATE check_in_cycles SET closed_processed_at = NULL WHERE id = $1",
      [cycle1.id],
    );
    await queryTestDatabase(
      "UPDATE groups SET status = 'canceled', ends_at = now() + interval '60 days' WHERE id = $1",
      [groupId],
    );

    const canceledBody = await expectTickRan();
    expect(canceledBody.cycles_closed).toBe(1);
    expect(canceledBody.cycles_scheduled).toBe(0);
    expect(canceledBody.enqueued.cycle_zero_submissions).toBe(0);
    expect(canceledBody.enqueued.cycle_missed_digest).toBe(0);

    const cycles = await queryTestDatabase<{
      cycle_number: number;
      closed_processed_at: Date | null;
    }>(
      "SELECT cycle_number, closed_processed_at FROM check_in_cycles WHERE group_id = $1 ORDER BY cycle_number",
      [groupId],
    );
    expect(cycles.rows).toHaveLength(1);
    expect(cycles.rows[0].closed_processed_at).not.toBeNull();
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("suppresses stale closure emails after extended downtime (>48h post-grace)", async () => {
    const { groupId, cycle1 } = await createStartedGroup(server.baseUrl, {
      groupName: "Mesa Atrasada",
    });

    await moveCycleToPast(groupId, cycle1.id, 10);
    await clearMailbox();

    const body = await expectTickRan();
    expect(body.cycles_closed).toBe(1);
    expect(body.cycles_scheduled).toBe(1);
    expect(body.enqueued.cycle_zero_submissions).toBe(0);
    expect(body.enqueued.cycle_missed_digest).toBe(0);
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("cleans sessions, magic_links, and rate_limits expired >7 days ago while preserving recent/valid rows", async () => {
    const userId = (
      await queryTestDatabase<{ id: string }>(
        "INSERT INTO users (email) VALUES ('cleanup@example.com') RETURNING id",
      )
    ).rows[0].id;

    await queryTestDatabase(
      `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES
         ($1, 'sess-old', statement_timestamp() - interval '8 days'),
         ($1, 'sess-recent-expired', statement_timestamp() - interval '6 days'),
         ($1, 'sess-valid', statement_timestamp() + interval '1 day');`,
      [userId],
    );
    await queryTestDatabase(
      `INSERT INTO magic_links (email, token_hash, expires_at) VALUES
         ('cleanup@example.com', 'ml-old', statement_timestamp() - interval '8 days'),
         ('cleanup@example.com', 'ml-recent-expired', statement_timestamp() - interval '6 days'),
         ('cleanup@example.com', 'ml-valid', statement_timestamp() + interval '15 minutes');`,
    );
    await queryTestDatabase(
      `INSERT INTO rate_limits (key, count, reset_at) VALUES
         ('rl-old', 3, statement_timestamp() - interval '8 days'),
         ('rl-recent-expired', 2, statement_timestamp() - interval '6 days'),
         ('rl-valid', 1, statement_timestamp() + interval '1 hour');`,
    );

    const body = await expectTickRan();
    expect(body.cleaned).toEqual({
      sessions: 1,
      magic_links: 1,
      rate_limits: 1,
    });

    const [sessions, magicLinks, rateLimits] = await Promise.all([
      queryTestDatabase<{ token_hash: string }>(
        "SELECT token_hash FROM sessions ORDER BY token_hash ASC",
      ),
      queryTestDatabase<{ token_hash: string }>(
        "SELECT token_hash FROM magic_links ORDER BY token_hash ASC",
      ),
      queryTestDatabase<{ key: string }>(
        "SELECT key FROM rate_limits ORDER BY key ASC",
      ),
    ]);
    expect(sessions.rows.map((r) => r.token_hash)).toEqual([
      "sess-recent-expired",
      "sess-valid",
    ]);
    expect(magicLinks.rows.map((r) => r.token_hash)).toEqual([
      "ml-recent-expired",
      "ml-valid",
    ]);
    expect(rateLimits.rows.map((r) => r.key)).toEqual([
      "rl-recent-expired",
      "rl-valid",
    ]);
  });

  it("honors active cron_locks lease, handles concurrent ticks, takes over expired lease, releases cleanly, and leaks no DB connections", async () => {
    const { cycle1 } = await createStartedGroup(server.baseUrl, {
      groupName: "Mesa Lock",
    });
    await openCycleNow(cycle1.id);
    await clearMailbox();

    // Active lease skips execution without touching cycles or outbox
    const activeOwner = randomUUID();
    await queryTestDatabase(
      `INSERT INTO cron_locks (lock_name, owner_id, locked_until)
       VALUES ('cron_tick', $1::uuid, statement_timestamp() + interval '2 minutes')`,
      [activeOwner],
    );

    const skippedBody = await expectTickOk();
    expect(skippedBody).toEqual({ ok: true, skipped: true });
    expect(
      (await queryTestDatabase("SELECT id FROM notification_outbox")).rows,
    ).toHaveLength(0);
    expect(await listEmails()).toHaveLength(0);

    // Expired lease is taken over by one of two real concurrent ticks and released cleanly
    await queryTestDatabase(
      `UPDATE cron_locks SET locked_until = statement_timestamp() - interval '1 second' WHERE lock_name = 'cron_tick'`,
    );
    const [tickA, tickB] = await Promise.all([expectTickOk(), expectTickOk()]);
    const ranCount = [tickA, tickB].filter((result) => !result.skipped).length;
    const skipCount = [tickA, tickB].filter((result) => result.skipped).length;
    expect(ranCount).toBeGreaterThanOrEqual(1);
    expect(skipCount).toBeLessThanOrEqual(1);

    const emails = await listEmails();
    expect(emails.map((e) => e.to[0]).sort()).toEqual([
      "ana@example.com",
      "bia@example.com",
    ]);

    const remainingLocks = await queryTestDatabase(
      "SELECT lock_name FROM cron_locks WHERE lock_name = 'cron_tick'",
    );
    expect(remainingLocks.rows).toHaveLength(0);

    const statusRes = await fetch(`${server.baseUrl}/api/v1/status`);
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      dependencies: { database: { opened_connections: number } };
    };
    expect(statusBody.dependencies.database.opened_connections).toBe(1);
  }, 25000);

  it("counts a check-in committed while closure waits for the cycle lock", async () => {
    const { groupId, cycle1, anaMemberId } = await createStartedGroup(
      server.baseUrl,
    );
    await moveCycleToPast(groupId, cycle1.id);
    await clearMailbox();

    const submitting = new Client(getTestEnvironment().database);
    await submitting.connect();
    let tickResult: ReturnType<typeof expectTickRan> | undefined;
    try {
      await submitting.query("BEGIN");
      const {
        rows: [{ pid }],
      } = await submitting.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      await submitting.query(
        "SELECT id FROM check_in_cycles WHERE id = $1 FOR SHARE",
        [cycle1.id],
      );
      await submitting.query(
        "INSERT INTO check_ins (cycle_id, group_member_id, submitted_in_grace) VALUES ($1, $2, true)",
        [cycle1.id, anaMemberId],
      );

      tickResult = expectTickRan();
      await expect
        .poll(
          async () => {
            const {
              rows: [row],
            } = await queryTestDatabase<{ waiting: boolean }>(
              `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
             WHERE $1::int = ANY(pg_blocking_pids(pid))
               AND query LIKE '%FROM check_in_cycles%'
               AND query LIKE '%FOR UPDATE%'
           ) AS waiting`,
              [pid],
            );
            return row.waiting;
          },
          { timeout: 5_000 },
        )
        .toBe(true);
      await submitting.query("COMMIT");
    } finally {
      await submitting.end();
      await tickResult;
    }

    expect((await tickResult)?.enqueued).toMatchObject({
      cycle_zero_submissions: 0,
      cycle_missed_digest: 1,
    });
    expect((await listEmails()).map((email) => email.to)).toEqual([
      ["ana@example.com"],
    ]);
  }, 25_000);

  it("suppresses a pending private notification after its recipient leaves", async () => {
    const { bia, path, cycle1, biaMemberId } = await createStartedGroup(
      server.baseUrl,
    );
    await queryTestDatabase(
      `INSERT INTO notification_outbox
         (dedupe_key, to_email, event_type, payload, cycle_id, recipient_member_id)
       VALUES ('pending-help', 'bia@example.com', 'help_request',
               '{"requester_name":"Ana","group_name":"Mesa"}', $1, $2)`,
      [cycle1.id, biaMemberId],
    );
    expect((await req(bia, `${path}/membership`, "DELETE")).status).toBe(200);
    await clearMailbox();

    await expectTickRan();
    const { rows } = await queryTestDatabase(
      "SELECT status, last_error FROM notification_outbox WHERE dedupe_key = 'pending-help'",
    );
    expect(rows).toEqual([
      {
        status: "failed",
        last_error: "recipient_ineligible_before_send",
      },
    ]);
    expect((await listEmails()).flatMap((email) => email.to)).not.toContain(
      "bia@example.com",
    );
  });

  it("suppresses a pending grace reminder after its recipient submits", async () => {
    const { ana, path, cycle1, anaMemberId, anaAnchorId } =
      await createStartedGroup(server.baseUrl);
    await moveCycleToGrace(cycle1.id);
    await queryTestDatabase(
      `INSERT INTO notification_outbox
         (dedupe_key, to_email, event_type, payload, cycle_id, recipient_member_id)
       SELECT 'pending-grace', 'ana@example.com', 'cycle_grace',
              jsonb_build_object('group_name', 'Mesa', 'cycle_number', cycle_number,
                'grace_ends_at', grace_ends_at, 'timezone', 'America/Sao_Paulo'),
              id, $2
       FROM check_in_cycles WHERE id = $1`,
      [cycle1.id, anaMemberId],
    );
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 5,
              past_14_days: "Avancei cinco itens ao longo da quinzena.",
              next_14_days: "Vou continuar o trabalho na próxima quinzena.",
            },
          ],
        })
      ).status,
    ).toBe(201);
    await clearMailbox();

    await expectTickRan();
    const { rows } = await queryTestDatabase(
      "SELECT status, last_error FROM notification_outbox WHERE dedupe_key = 'pending-grace'",
    );
    expect(rows).toEqual([
      {
        status: "failed",
        last_error: "check_in_submitted_before_send",
      },
    ]);
    expect((await listEmails()).map((email) => email.to)).toEqual([
      ["bia@example.com"],
    ]);
  });

  it("enforces lock_owner fencing, attempts increment, poison-pill failure, pre-send expiry suppression, and future retry deferral", async () => {
    const { cycle1, anaMemberId } = await createStartedGroup(server.baseUrl);
    const oldOwner = randomUUID();
    const activeOwner = randomUUID();
    const futureClose = "2028-01-18T03:00:00.000Z";
    const pastIso = "2026-01-18T03:00:00.000Z";

    const seeded = await queryTestDatabase<{ id: string; dedupe_key: string }>(
      `INSERT INTO notification_outbox (dedupe_key, to_email, event_type, payload, status, attempts, lock_owner, locked_until, next_retry_at)
       VALUES
         ('stale-key', 'ana@example.com', 'cycle_open', jsonb_build_object('group_name','Mesa Recuperada','cycle_number',1,'closes_at',$1::text,'timezone','America/Sao_Paulo'), 'processing', 1, $3::uuid, statement_timestamp() - interval '1 minute', statement_timestamp() - interval '1 minute'),
         ('active-key', 'active@example.com', 'cycle_open', jsonb_build_object('group_name','Mesa Ativa','cycle_number',1,'closes_at',$1::text,'timezone','America/Sao_Paulo'), 'processing', 1, $4::uuid, statement_timestamp() + interval '2 minutes', statement_timestamp() - interval '1 minute'),
         ('poison-key', 'poison@example.com', 'cycle_open', jsonb_build_object('group_name','Mesa Poison','cycle_number',1,'closes_at',$1::text,'timezone','America/Sao_Paulo'), 'processing', 5, $3::uuid, statement_timestamp() - interval '1 minute', statement_timestamp() - interval '1 minute'),
         ('expired-open-key', 'expopen@example.com', 'cycle_open', jsonb_build_object('group_name','Mesa Expirada','cycle_number',1,'closes_at',$2::text,'timezone','America/Sao_Paulo'), 'pending', 0, NULL, NULL, statement_timestamp() - interval '1 minute'),
         ('expired-grace-key', 'expgrace@example.com', 'cycle_grace', jsonb_build_object('group_name','Mesa Expirada','cycle_number',1,'grace_ends_at',$2::text,'timezone','America/Sao_Paulo'), 'pending', 0, NULL, NULL, statement_timestamp() - interval '1 minute'),
         ('future-retry-key', 'future@example.com', 'cycle_open', jsonb_build_object('group_name','Mesa Futura','cycle_number',1,'closes_at',$1::text,'timezone','America/Sao_Paulo'), 'pending', 1, NULL, NULL, statement_timestamp() + interval '30 minutes')
       RETURNING id, dedupe_key`,
      [futureClose, pastIso, oldOwner, activeOwner],
    );
    const idByKey = new Map(seeded.rows.map((r) => [r.dedupe_key, r.id]));
    await queryTestDatabase(
      "UPDATE notification_outbox SET cycle_id = $1, recipient_member_id = $2 WHERE dedupe_key = 'stale-key'",
      [cycle1.id, anaMemberId],
    );

    await clearMailbox();

    const tickBody = await expectTickRan();
    expect(tickBody.outbox.claimed).toBe(3); // stale + expired-open + expired-grace
    expect(tickBody.outbox.sent).toBe(1); // stale
    expect(tickBody.outbox.failed).toBe(3); // poison + expired-open + expired-grace

    const rows = (
      await queryTestDatabase<{
        dedupe_key: string;
        status: string;
        attempts: number;
        lock_owner: string | null;
        locked_until: Date | null;
        last_error: string | null;
        sent_at: Date | null;
      }>(
        `SELECT dedupe_key, status, attempts, lock_owner, locked_until, last_error, sent_at
         FROM notification_outbox`,
      )
    ).rows;
    const byKey = new Map(rows.map((r) => [r.dedupe_key, r]));

    expect(byKey.get("stale-key")).toMatchObject({
      status: "sent",
      attempts: 2,
      lock_owner: null,
      locked_until: null,
      last_error: null,
    });
    expect(byKey.get("stale-key")?.sent_at).not.toBeNull();

    // Active fenced row was untouched
    expect(byKey.get("active-key")).toMatchObject({
      status: "processing",
      attempts: 1,
      lock_owner: activeOwner,
    });

    // Old owner can no longer clobber reclaimed row
    const staleUpdate = await queryTestDatabase(
      `UPDATE notification_outbox
       SET status = 'pending', lock_owner = NULL, locked_until = NULL
       WHERE id = $1::uuid AND status = 'processing' AND lock_owner = $2::uuid`,
      [idByKey.get("stale-key"), oldOwner],
    );
    expect(staleUpdate.rowCount).toBe(0);

    expect(byKey.get("poison-key")).toMatchObject({
      status: "failed",
      attempts: 5,
      lock_owner: null,
      locked_until: null,
      last_error: "max_attempts_exceeded",
    });
    expect(byKey.get("expired-open-key")).toMatchObject({
      status: "failed",
      attempts: 1,
      lock_owner: null,
      last_error: "expired_before_send",
    });
    expect(byKey.get("expired-grace-key")).toMatchObject({
      status: "failed",
      attempts: 1,
      lock_owner: null,
      last_error: "expired_before_send",
    });
    expect(byKey.get("future-retry-key")).toMatchObject({
      status: "pending",
      attempts: 1,
      lock_owner: null,
    });

    const emails = await listEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toEqual(["ana@example.com"]);
  });

  it("delivers check-in help_request via onlyIds without flushing unrelated pending rows and avoids duplicate rows on toggle", async () => {
    const { ana, path, cycle1, anaAnchorId } = await createStartedGroup(
      server.baseUrl,
      { groupName: "Mesa Apoio" },
    );
    await openCycleNow(cycle1.id);

    // Seed an unrelated pending row that must NOT be sent by POST /check-in
    await queryTestDatabase(
      `INSERT INTO notification_outbox (dedupe_key, to_email, event_type, payload, status, next_retry_at)
       VALUES (
         'unrelated-pending-key',
         'unrelated@example.com',
         'cycle_open',
         '{"group_name":"Outra Mesa","cycle_number":1,"closes_at":"2028-01-18T03:00:00.000Z","timezone":"America/Sao_Paulo"}'::jsonb,
         'pending',
         statement_timestamp() - interval '1 minute'
       )`,
    );
    await clearMailbox();

    const baseEntry = {
      goal_id: anaAnchorId,
      status: "stuck" as const,
      reported_value: 5,
      past_14_days: "Travei na metade da meta e preciso de uma ideia.",
      requested_help: true,
    };
    const submitRes = await req(
      ana,
      `${path}/cycles/${cycle1.id}/check-in`,
      "POST",
      { entries: [baseEntry] },
    );
    expect(submitRes.status).toBe(201);

    // Unrelated pending row was NOT dispatched by check-in's onlyIds pass
    const unrelated = (
      await queryTestDatabase<{ status: string }>(
        "SELECT status FROM notification_outbox WHERE dedupe_key = 'unrelated-pending-key'",
      )
    ).rows[0];
    expect(unrelated.status).toBe("pending");

    const helpRows = (
      await queryTestDatabase<{
        dedupe_key: string;
        to_email: string;
        status: string;
        sent_at: Date | null;
      }>(
        "SELECT dedupe_key, to_email, status, sent_at FROM notification_outbox WHERE event_type = 'help_request'",
      )
    ).rows;
    expect(helpRows).toHaveLength(1);
    expect(helpRows[0].to_email).toBe("bia@example.com");
    expect(helpRows[0].dedupe_key).toMatch(/^help:/);
    expect(helpRows[0].status).toBe("sent");
    expect(helpRows[0].sent_at).not.toBeNull();

    const helpEmails = await listEmails();
    expect(helpEmails).toHaveLength(1);
    expect(helpEmails[0].to).toEqual(["bia@example.com"]);
    expect(helpEmails[0].subject).toBe("Pedido de apoio no Aliança");
    expect(helpEmails[0].text).toContain("Ana pediu apoio do grupo Mesa Apoio");

    // Toggle requested_help true -> false -> true creates no duplicate outbox row
    await clearMailbox();
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [{ ...baseEntry, requested_help: false }],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [baseEntry],
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await queryTestDatabase(
          "SELECT id FROM notification_outbox WHERE event_type = 'help_request'",
        )
      ).rows,
    ).toHaveLength(1);
    expect(await listEmails()).toHaveLength(0);
  }, 25000);

  it("rejects invalid dedupeKey values in enqueueOutboxItems and sorts valid keys on insert", async () => {
    const deliveryContext = {
      cycleId: randomUUID(),
      recipientMemberId: randomUUID(),
    };
    const client = new Client(getTestEnvironment().database);
    await client.connect();
    try {
      expect(await enqueueOutboxItems(client, [])).toEqual([]);

      for (const badKey of [
        "",
        "k".repeat(257),
        "open:with space",
        "open:ação",
      ]) {
        await expect(
          enqueueOutboxItems(client, [
            {
              dedupeKey: badKey,
              ...deliveryContext,
              toEmail: "User@Example.com",
              eventType: "help_request",
              payload: { requester_name: "Ana", group_name: "Mesa" },
            },
          ]),
        ).rejects.toThrow(/dedupeKey/);
      }

      const ids = await enqueueOutboxItems(client, [
        {
          dedupeKey: "z-key",
          ...deliveryContext,
          toEmail: "  UPPER@EXAMPLE.COM ",
          eventType: "help_request",
          payload: { requester_name: "Ana", group_name: "Mesa" },
        },
        {
          dedupeKey: "a-key",
          ...deliveryContext,
          toEmail: "second@example.com",
          eventType: "help_request",
          payload: { requester_name: "Bia", group_name: "Mesa" },
        },
      ]);
      expect(ids).toHaveLength(2);
      const stored = await queryTestDatabase<{
        dedupe_key: string;
        to_email: string;
      }>("SELECT dedupe_key, to_email FROM notification_outbox ORDER BY ctid");
      expect(stored.rows).toEqual([
        { dedupe_key: "a-key", to_email: "second@example.com" },
        { dedupe_key: "z-key", to_email: "upper@example.com" },
      ]);
    } finally {
      await client.end();
    }
  });
});
