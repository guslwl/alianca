import { Client } from "pg";
import { createStartedGroup } from "@/tests/helpers/api";
import { getTestEnvironment } from "@/tests/helpers/environment";
import { firstEligibleCycleSQL } from "@/models/group-calendar";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { confirmToken, requestToken } from "@/tests/helpers/auth";
import { queryTestDatabase } from "@/tests/helpers/database";
import { clearMailbox } from "@/tests/helpers/email";
import { migrateTestDatabase } from "@/tests/helpers/migrations";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

const numeric = {
  title: "Reduzir o saldo devedor",
  measurement_type: "numeric",
  direction: "decrease",
  baseline_value: 1234.56,
  target_value: 0,
  unit: "reais",
  private_notes: "Estratégia particular",
  why_context: "Uma razão pessoal",
};
const milestones = {
  title: "Publicar o livro",
  measurement_type: "milestones",
  milestones: ["Escrever", "Revisar", "Publicar"],
};
const onboarding = {
  terms_accepted: true,
  anchor_goal: numeric,
  letter_content: "Lembre-se de quando tudo começou.",
  hope_note: "Um passo a cada dia.",
};

let server: TestServer;

async function login(name: string) {
  const { baseUrl } = server;
  const session = await confirmToken(
    baseUrl,
    await requestToken(baseUrl, name + "@example.com"),
  );
  if (session.status !== 201) throw new Error("Login failed");
  await session.body?.cancel();
  return session.headers.get("set-cookie")!.split(";")[0];
}

function request(cookie: string, path: string, method = "GET", body?: unknown) {
  return fetch(server.baseUrl + "/api/v1/" + path, {
    method,
    headers: {
      Cookie: cookie,
      Origin: server.baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function form(cookie: string, path: string) {
  const { membership } = await (
    await request(cookie, path + "/onboarding")
  ).json();
  return { ...onboarding, membership_id: membership.id };
}

async function create() {
  const owner = await login("owner");
  const response = await request(owner, "groups", "POST", {
    name: "Leituras",
    user_name: "Ana",
  });
  expect(response.status).toBe(201);
  const { group, invite_code } = await response.json();
  return {
    owner,
    group,
    path: "groups/" + group.id,
    invite: "invites/" + invite_code,
  };
}

describe("Group and invite APIs", () => {
  beforeAll(async () => {
    server = await startTestServer();
    await migrateTestDatabase(server.baseUrl);
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  beforeEach(async () => {
    await clearMailbox();
    await queryTestDatabase(
      "DELETE FROM groups; DELETE FROM users; DELETE FROM magic_links; DELETE FROM rate_limits;",
    );
  });
  afterAll(async () => {
    await server?.stop();
  });

  it("requires a session, same origin, a valid timezone, a future date and a name", async () => {
    expect((await request("", "groups", "POST", {})).status).toBe(401);
    const cookie = await login("owner");
    const denied = await fetch(server.baseUrl + "/api/v1/groups", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(denied.status).toBe(403);
    const group = { name: "Livros", user_name: "Ana" };
    for (const input of [
      { name: group.name },
      { ...group, name: "\u{1f4da}" },
      { ...group, name: "Dupla\u0000" },
      { ...group, timezone: "Invalid/City" },
      { ...group, ends_at: "2000-01-01" },
      {
        ...group,
        ends_at: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      },
      { ...group, status: "active" },
    ]) {
      expect((await request(cookie, "groups", "POST", input)).status).toBe(400);
    }
    const user = await request(cookie, "user");
    expect(await user.json()).toMatchObject({
      user: { name: null },
      membership: null,
    });

    const response = await request(cookie, "groups", "POST", {
      ...group,
      timezone: "America/New_York",
      ends_at: "2099-06-30",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      group: {
        name: "Livros",
        status: "draft",
        started_at: null,
        ends_at: "2099-06-30T13:00:00.000Z",
      },
      membership: {
        group_id: body.group.id,
        role: "owner",
        status: "preparing",
        first_eligible_cycle_number: null,
      },
    });
    expect(await (await request(cookie, "user")).json()).toMatchObject({
      user: { name: "Ana" },
      membership: body.membership,
    });
    expect((await request(cookie, "groups", "POST", group)).status).toBe(403);
  });

  it("rotates the owner-only invitation, restricts preparation and releases everyone on cancellation", async () => {
    const { owner, path, invite, group } = await create();
    const guest = await login("guest");
    expect((await request("", invite)).status).toBe(401);
    expect((await request("", invite, "POST")).status).toBe(401);
    const preview = await request(guest, invite);
    expect(await preview.json()).toEqual({ group });
    expect(await (await request(guest, "user")).json()).toMatchObject({
      membership: null,
    });
    const code = await (await request(owner, path + "/invite")).json();
    expect("invites/" + code.invite_code).toBe(invite);
    const rotated = await (
      await request(owner, path + "/invite", "POST")
    ).json();
    expect((await request(guest, invite, "POST")).status).toBe(404);
    const nextInvite = "invites/" + rotated.invite_code;
    const joined = await request(guest, nextInvite, "POST");
    expect(joined.status).toBe(201);
    expect(await joined.json()).toMatchObject({
      membership: { role: "member", status: "preparing" },
    });
    expect((await request(guest, nextInvite, "POST")).status).toBe(403);
    expect((await request(guest, path)).status).toBe(403);
    expect((await request(guest, path + "/invite")).status).toBe(403);
    expect((await request(guest, path + "/invite", "POST")).status).toBe(403);
    expect((await request(guest, path, "DELETE")).status).toBe(403);
    const preparation = await request(guest, path + "/onboarding");
    expect(await preparation.json()).toEqual({
      group,
      name: null,
      membership: expect.objectContaining({ status: "preparing" }),
    });
    expect((await request(owner, path, "DELETE")).status).toBe(200);
    for (const cookie of [guest, owner]) {
      expect(await (await request(cookie, "user")).json()).toMatchObject({
        membership: null,
      });
    }
    expect((await request(guest, nextInvite, "POST")).status).toBe(404);
    expect(
      (await request(owner, "groups", "POST", { name: "Outro grupo" })).status,
    ).toBe(201);
  });

  it("rejects invalid onboarding and rolls back a failed insert before sealing anything", async () => {
    const { path, invite } = await create();
    const guest = await login("guest");
    await request(guest, invite, "POST");
    const draft = await form(guest, path);
    const submit = (fields: object) =>
      request(guest, path + "/onboarding", "POST", {
        ...draft,
        name: "Bia",
        ...fields,
      });
    for (const input of [
      { name: undefined },
      { membership_id: undefined },
      { letter_content: "a".repeat(10001) },
      { hope_note: "a".repeat(2001) },
      { anchor_goal: { ...numeric, unit: "a".repeat(41) } },
      { anchor_goal: { ...numeric, why_context: "a".repeat(2001) } },
      { anchor_goal: { ...numeric, private_notes: "a".repeat(5001) } },
      { terms_accepted: false },
      { letter_content: "curta" },
      { letter_content: "\u{1f4da}".repeat(10) },
      { anchor_goal: { ...numeric, title: "A\u{1f4da}" } },
      { anchor_goal: { ...numeric, target_value: numeric.baseline_value } },
      { anchor_goal: { ...numeric, direction: "increase" } },
      { anchor_goal: { ...numeric, target_value: 0.111 } },
      { anchor_goal: { ...numeric, current_value: 10 } },
      { anchor_goal: { ...milestones, milestones: ["Um"] } },
      { anchor_goal: { ...milestones, milestones: Array(11).fill("Um") } },
      { anchor_goal: { ...milestones, deadline_at: "9999-12-31" } },
    ]) {
      expect((await submit(input)).status).toBe(400);
    }
    expect(await (await request(guest, "user")).json()).toMatchObject({
      user: { name: null },
      membership: { status: "preparing" },
    });
    expect((await queryTestDatabase("SELECT id FROM goals")).rows).toHaveLength(
      0,
    );
    expect(
      (
        await queryTestDatabase(
          "SELECT id FROM group_members WHERE letter_sealed_at IS NOT NULL",
        )
      ).rows,
    ).toHaveLength(0);
  });

  it("seals once, persists both SMART modes, starts once and transfers ownership on exit", async () => {
    const { owner, group, path, invite } = await create();
    const guest = await login("guest");
    const late = await login("late");
    expect((await request(guest, invite, "POST")).status).toBe(201);
    const ownerForm = await form(owner, path);
    const submit = async (cookie: string, fields: object) =>
      request(cookie, path + "/onboarding", "POST", {
        ...(cookie === owner ? ownerForm : await form(cookie, path)),
        ...fields,
      });
    const results = await Promise.all([submit(owner, {}), submit(owner, {})]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    const sealed = await results.find((r) => r.ok)!.json();
    expect(sealed).toEqual({
      anchor_goal_id: expect.any(String),
      membership: expect.objectContaining({
        status: "active",
        first_eligible_cycle_number: 1,
      }),
    });
    expect((await request(owner, path + "/onboarding")).status).toBe(403);
    const start = () => request(owner, path + "/start", "POST");
    expect((await start()).status).toBe(409);
    expect(
      (await submit(guest, { name: "Bia", anchor_goal: milestones })).status,
    ).toBe(200);
    const goals = await queryTestDatabase(`
      SELECT baseline_value, target_value, current_value, deadline_at, why_is_public,
             private_notes, letter_content, hope_note, letter_sealed_at
        FROM goals g JOIN group_members m ON g.group_member_id=m.id
        WHERE g.is_anchor AND m.role='owner'`);
    expect(goals.rows).toEqual([
      {
        baseline_value: "1234.56",
        target_value: "0.00",
        current_value: "1234.56",
        deadline_at: new Date(group.ends_at),
        why_is_public: false,
        private_notes: numeric.private_notes,
        letter_content: onboarding.letter_content,
        hope_note: onboarding.hope_note,
        letter_sealed_at: expect.any(Date),
      },
    ]);
    expect(
      (
        await queryTestDatabase(
          "SELECT title FROM goal_milestones ORDER BY position",
        )
      ).rows,
    ).toEqual(milestones.milestones.map((title) => ({ title })));
    expect((await request(guest, path + "/start", "POST")).status).toBe(403);
    expect(
      (
        await request(
          owner,
          path + "/goals/" + sealed.anchor_goal_id,
          "PATCH",
          {
            title: "Quitar o financiamento",
            unit: "R$",
            deadline_at: new Date(Date.now() + 3 * 86400000)
              .toISOString()
              .slice(0, 10),
          },
        )
      ).status,
    ).toBe(200);
    const starts = await Promise.all([start(), start()]);
    expect(starts.map((r) => r.status).sort()).toEqual([200, 403]);
    const started = await starts.find((r) => r.ok)!.json();
    expect(started.group).toMatchObject({
      status: "active",
      started_at: expect.any(String),
      ends_at: group.ends_at,
    });
    expect((await request(owner, path, "DELETE")).status).toBe(403);
    expect((await request(late, path)).status).toBe(403);
    expect((await request(late, invite, "POST")).status).toBe(201);
    const activated = await submit(late, {
      name: "Caio",
      anchor_goal: { ...numeric, direction: "increase", target_value: 2000 },
    });
    expect(await activated.json()).toMatchObject({
      membership: { first_eligible_cycle_number: 2 },
    });
    const overview = await (await request(guest, path)).json();
    expect(overview).toEqual({
      group: started.group,
      members: ["Ana", "Bia", "Caio"].map((name, i) => ({
        id: expect.any(String),
        name,
        role: i === 0 ? "owner" : "member",
        status: "active",
      })),
    });
    expect((await request(owner, path + "/membership", "DELETE")).status).toBe(
      200,
    );
    expect(await (await request(owner, "user")).json()).toMatchObject({
      membership: null,
    });
    expect(await (await request(guest, "user")).json()).toMatchObject({
      membership: { role: "owner" },
    });
    expect((await request(owner, invite, "POST")).status).toBe(404);
    expect((await request(owner, path)).status).toBe(403);
  }, 20000);

  it("rechecks the time left to start a draft after its members have sealed letters", async () => {
    const { owner, invite, path, group } = await create();
    const guest = await login("guest");
    await request(guest, invite, "POST");
    for (const cookie of [owner, guest]) {
      expect(
        (
          await request(cookie, path + "/onboarding", "POST", {
            ...(await form(cookie, path)),
            name: "Ana",
          })
        ).status,
      ).toBe(200);
    }
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() + interval '4 days' WHERE id = $1",
      [group.id],
    );
    expect((await request(owner, path + "/start", "POST")).status).toBe(409);
    expect(
      (
        await queryTestDatabase(
          "SELECT status, started_at FROM groups WHERE id = $1",
          [group.id],
        )
      ).rows,
    ).toEqual([{ status: "draft", started_at: null }]);
  });

  it("allows only one current group even with simultaneous invitations", async () => {
    const { invite } = await create();
    const other = await login("other");
    const { invite_code } = await (
      await request(other, "groups", "POST", {
        name: "Outro grupo",
        user_name: "João",
      })
    ).json();
    const guest = await login("guest");
    const results = await Promise.all(
      [invite, "invites/" + invite_code].map((path) =>
        request(guest, path, "POST"),
      ),
    );
    expect(results.filter((response) => response.status === 201)).toHaveLength(
      1,
    );
    expect([403, 409]).toContain(
      results.find((response) => !response.ok)?.status,
    );
    expect(
      (
        await queryTestDatabase(
          "SELECT id FROM group_members WHERE role='member'",
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("rejects a stale form after account changes and rejoining", async () => {
    const { owner, path, invite } = await create();
    const guest = await login("guest");
    await request(guest, invite, "POST");
    const data = { ...(await form(guest, path)), name: "Bia" };
    expect(
      (await request(owner, path + "/onboarding", "POST", data)).status,
    ).toBe(409);
    await request(guest, path + "/membership", "DELETE");
    expect((await request(guest, invite, "POST")).status).toBe(201);
    expect(
      (await request(guest, path + "/onboarding", "POST", data)).status,
    ).toBe(409);
    expect((await queryTestDatabase("SELECT id FROM goals")).rows).toEqual([]);
    expect(
      (
        await queryTestDatabase(
          "SELECT id FROM group_members WHERE terms_accepted_at IS NOT NULL OR letter_content IS NOT NULL OR hope_note IS NOT NULL",
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await queryTestDatabase("SELECT name FROM users WHERE name IS NOT NULL"))
        .rows,
    ).toEqual([{ name: "Ana" }]);
  });

  it("rejects oversized JSON with and without a declared length", async () => {
    const { owner, path } = await create();
    const body = JSON.stringify({
      ...(await form(owner, path)),
      letter_content: "á".repeat(66000),
    });
    for (const payload of [
      body,
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(body));
          c.close();
        },
      }),
    ]) {
      const options = {
        method: "POST",
        headers: {
          Origin: server.baseUrl,
          Cookie: owner,
          "Content-Type": "application/json",
        },
        body: payload,
        duplex: "half",
      };
      const response = await fetch(
        server.baseUrl + "/api/v1/" + path + "/onboarding",
        options,
      );
      expect(response.status).toBe(413);
    }
    expect((await queryTestDatabase("SELECT id FROM goals")).rows).toEqual([]);
  });

  it("rejects a draft without a viable window while allowing exit and cancellation", async () => {
    const { owner, path, invite } = await create();
    const guest = await login("guest");
    const other = await login("other");
    await request(guest, invite, "POST");
    const body = { ...(await form(guest, path)), name: "Bia" };
    await queryTestDatabase(
      "UPDATE groups SET ends_at=now()+interval '4 days'",
    );
    expect((await request(other, invite)).status).toBe(404);
    expect((await request(other, invite, "POST")).status).toBe(404);
    expect((await request(owner, path + "/invite", "POST")).status).toBe(409);
    expect(
      (await request(guest, path + "/onboarding", "POST", body)).status,
    ).toBe(409);
    expect((await queryTestDatabase("SELECT id FROM goals")).rows).toEqual([]);
    expect(
      (
        await queryTestDatabase(
          "SELECT id FROM group_members WHERE letter_sealed_at IS NOT NULL",
        )
      ).rows,
    ).toEqual([]);
    expect((await request(guest, path + "/membership", "DELETE")).status).toBe(
      200,
    );
    expect((await request(owner, path, "DELETE")).status).toBe(200);
  });

  it.each([
    ["2027-11-07T05:50Z", "2027-11-07T06:10Z", 2],
    ["2027-10-24T05:50Z", "2027-11-07T05:55Z", 2],
    ["2027-10-24T05:50Z", "2027-11-07T06:49:59Z", 2],
    ["2027-10-24T05:50Z", "2027-11-07T06:50Z", 3],
    ["2027-02-28T07:30Z", "2027-03-14T07:29:59Z", 2],
    ["2027-02-28T07:30Z", "2027-03-14T07:30Z", 3],
  ] as const)(
    "uses absolute boundaries from %s to %s",
    async (start, at, expected) => {
      const result = await queryTestDatabase(
        `SELECT ${firstEligibleCycleSQL} AS eligible FROM (
      SELECT 'active' AS status, 'America/New_York' AS timezone, $1::timestamptz AS started_at, $2::timestamptz AS activation_time
    ) g`,
        [start, at],
      );
      expect(result.rows[0].eligible).toBe(expected);
    },
  );

  it("releases all members at ends_at without waiting for cron and preserves letters", async () => {
    const { ana, bia, groupId, path, inviteCode } = await createStartedGroup(
      server.baseUrl,
    );
    const guest = await login("guest");
    expect((await request(guest, "invites/" + inviteCode, "POST")).status).toBe(
      201,
    );
    await queryTestDatabase("UPDATE groups SET ends_at = now() WHERE id = $1", [
      groupId,
    ]);
    for (const cookie of [ana, bia, guest]) {
      expect(
        (await (await request(cookie, "user")).json()).membership,
      ).toBeNull();
    }
    const next = await request(ana, "groups", "POST", { name: "Próximo ano" });
    expect(next.status).toBe(201);
    const { invite_code } = await next.json();
    expect((await request(bia, "invites/" + invite_code, "POST")).status).toBe(
      201,
    );
    expect(
      (
        await queryTestDatabase(
          `SELECT g.status, m.status AS member, m.left_at FROM groups g
       JOIN group_members m ON m.group_id = g.id WHERE g.id = $1`,
          [groupId],
        )
      ).rows,
    ).toEqual(
      Array(3).fill({ status: "completed", member: "archived", left_at: null }),
    );
    expect(
      (await (await request(ana, path + "/capsule")).json()).capsule
        .letter_content,
    ).toBeTruthy();
  }, 20000);

  it("allows accepting an invite directly from an expired draft", async () => {
    const { owner, group } = await create();
    const host = await login("host");
    const next = await request(host, "groups", "POST", {
      name: "Novo grupo",
      user_name: "Bia",
    });
    const { invite_code } = await next.json();
    await queryTestDatabase("UPDATE groups SET ends_at = now() WHERE id = $1", [
      group.id,
    ]);
    expect(
      (await request(owner, "invites/" + invite_code, "POST")).status,
    ).toBe(201);
    expect(
      (
        await queryTestDatabase("SELECT status FROM groups WHERE id = $1", [
          group.id,
        ])
      ).rows,
    ).toEqual([{ status: "canceled" }]);
  });

  it("rechecks expiration after waiting for a group lock", async () => {
    const { invite } = await create();
    const guest = await login("guest");
    const client = new Client(getTestEnvironment().database);
    await client.connect();
    try {
      await client.query(
        "UPDATE groups SET status='active',started_at=now(),ends_at=clock_timestamp()+interval '2 seconds'",
      );
      await client.query("BEGIN");
      await client.query("SELECT id FROM groups FOR UPDATE");
      const pending = request(guest, invite, "POST");
      await expect
        .poll(
          async () =>
            (
              await client.query(
                "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting",
              )
            ).rows[0].waiting,
          { timeout: 4000, interval: 25 },
        )
        .toBe(true);
      await client.query(
        "SELECT pg_sleep(greatest(0,extract(epoch FROM ends_at-clock_timestamp()))) FROM groups",
      );
      await client.query("COMMIT");
      expect((await pending).status).toBe(404);
      expect(await (await request(guest, "user")).json()).toMatchObject({
        membership: null,
      });
    } finally {
      await client.end();
    }
  }, 15000);

  it("allows simultaneous shared reads and promotes a preparing member before canceling an empty draft", async () => {
    const { owner, invite, path } = await create();
    const guest = await login("guest");
    await request(guest, invite, "POST");
    const client = new Client(getTestEnvironment().database);
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM groups FOR SHARE");
      await client.query("SELECT id FROM group_members FOR SHARE");
      for (const suffix of ["/invite", "/onboarding"]) {
        const response = await fetch(
          server.baseUrl + "/api/v1/" + path + suffix,
          { headers: { Cookie: owner }, signal: AbortSignal.timeout(2000) },
        );
        expect(response.status).toBe(200);
      }
    } finally {
      await client.end();
    }
    expect((await request(owner, path + "/membership", "DELETE")).status).toBe(
      200,
    );
    expect(await (await request(guest, "user")).json()).toMatchObject({
      membership: { role: "owner", status: "preparing" },
    });
    expect((await request(guest, path + "/membership", "DELETE")).status).toBe(
      200,
    );
    expect((await queryTestDatabase("SELECT status FROM groups")).rows).toEqual(
      [{ status: "canceled" }],
    );
  });

  it("isolates two owners with existing memberships", async () => {
    const { path, invite } = await create();
    const other = await login("other");
    await request(other, "groups", "POST", {
      name: "Outro grupo",
      user_name: "João",
    });
    for (const [suffix, method] of [
      ["", "GET"],
      ["", "DELETE"],
      ["/invite", "GET"],
      ["/invite", "POST"],
      ["/onboarding", "GET"],
      ["/membership", "DELETE"],
      ["/start", "POST"],
    ]) {
      expect((await request(other, path + suffix, method)).status).toBe(403);
    }
    expect((await request(other, invite)).status).toBe(403);
    expect((await request(other, invite, "POST")).status).toBe(403);
  });

  it("serializes competing requests for the eighth place", async () => {
    const { invite, group } = await create();
    const a = await login("a");
    const b = await login("b");
    await queryTestDatabase(
      `
      WITH extra AS (
        INSERT INTO users (email) SELECT 'user'||n||'@example.com' FROM generate_series(1,6) n RETURNING id
      )
      INSERT INTO group_members (user_id,group_id) SELECT id,$1 FROM extra`,
      [group.id],
    );
    const results = await Promise.all(
      [a, b].map((cookie) => request(cookie, invite, "POST")),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      (await queryTestDatabase("SELECT id FROM group_members")).rows,
    ).toHaveLength(8);
  });
});
