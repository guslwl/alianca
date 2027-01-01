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

let server: TestServer;

async function login(name: string) {
  const { baseUrl } = server;
  const session = await confirmToken(
    baseUrl,
    await requestToken(baseUrl, `${name}@example.com`),
  );
  if (session.status !== 201) throw new Error("Login failed");
  await session.body?.cancel();
  return session.headers.get("set-cookie")!.split(";")[0];
}

function request(cookie: string, path: string, method = "GET", body?: unknown) {
  return fetch(`${server.baseUrl}/api/v1/${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      Origin: server.baseUrl,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function setupActiveGroup() {
  const ana = await login("ana");
  const bia = await login("bia");

  const created = await (
    await request(ana, "groups", "POST", {
      name: "Mesa de Foco",
      user_name: "Ana",
    })
  ).json();

  const groupId = created.group.id as string;
  const path = `groups/${groupId}`;

  await request(bia, `invites/${created.invite_code}`, "POST");

  const anaForm = await (await request(ana, `${path}/onboarding`)).json();
  const anaOnboard = await (
    await request(ana, `${path}/onboarding`, "POST", {
      membership_id: anaForm.membership.id,
      terms_accepted: true,
      anchor_goal: {
        title: "Correr 300 km no ano",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 300,
        unit: "km",
        why_context: "Motivo secreto da Ana",
        why_is_public: false,
        private_notes: "Treinar terça e quinta cedo",
      },
      letter_content: "Quero chegar em dezembro com constância na corrida.",
      hope_note: "Basta calçar o tênis.",
    })
  ).json();

  const biaForm = await (await request(bia, `${path}/onboarding`)).json();
  const biaOnboard = await (
    await request(bia, `${path}/onboarding`, "POST", {
      membership_id: biaForm.membership.id,
      name: "Bia",
      terms_accepted: true,
      anchor_goal: {
        title: "Lançar aplicativo pessoal",
        measurement_type: "milestones",
        milestones: ["Protótipo", "Beta", "Lançamento"],
        why_context: "Quero compartilhar com amigos",
        why_is_public: true,
        private_notes: "Notas confidenciais da Bia",
      },
      letter_content: "Quero olhar para trás e ver o app publicado.",
      hope_note: "Um commit pequeno por vez.",
    })
  ).json();

  expect((await request(ana, `${path}/start`, "POST")).status).toBe(200);

  return {
    ana,
    bia,
    groupId,
    path,
    inviteCode: created.invite_code as string,
    anaMemberId: anaOnboard.membership.id as string,
    biaMemberId: biaOnboard.membership.id as string,
    anaAnchorId: anaOnboard.anchor_goal_id as string,
    biaAnchorId: biaOnboard.anchor_goal_id as string,
  };
}

describe("SMART goals APIs", () => {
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

  it("enforces privacy, CRUD rules, active goal limits, anchor invariants, and promotion", async () => {
    const {
      ana,
      bia,
      path,
      inviteCode,
      anaMemberId,
      biaMemberId,
      anaAnchorId,
      biaAnchorId,
    } = await setupActiveGroup();

    // Unauthenticated & preparing & outsider isolation
    expect((await request("", `${path}/goals`)).status).toBe(401);
    const preparing = await login("prep");
    await request(preparing, `invites/${inviteCode}`, "POST");
    expect((await request(preparing, `${path}/goals`)).status).toBe(403);
    expect(
      (
        await request(preparing, `${path}/goals`, "POST", {
          title: "Meta prematura",
          measurement_type: "milestones",
          milestones: ["A", "B"],
        })
      ).status,
    ).toBe(403);

    const outsider = await login("outsider");
    expect((await request(outsider, `${path}/goals`)).status).toBe(403);

    // Scheduled phase: unlocked peer projection strips private_notes and respects why_is_public
    const anaGoalsRes = await request(ana, `${path}/goals`);
    expect(anaGoalsRes.status).toBe(200);
    const anaGoalsBody = await anaGoalsRes.json();
    expect(anaGoalsBody.goals).toHaveLength(2);

    const anaOwn = anaGoalsBody.goals.find(
      (g: { id: string }) => g.id === anaAnchorId,
    );
    const biaFromAna = anaGoalsBody.goals.find(
      (g: { id: string }) => g.id === biaAnchorId,
    );
    expect(anaOwn).toMatchObject({
      is_anchor: true,
      why_context: "Motivo secreto da Ana",
      why_is_public: false,
      private_notes: "Treinar terça e quinta cedo",
      baseline_value: 0,
      target_value: 300,
      current_value: 0,
      veiled: false,
    });
    expect("private_notes" in biaFromAna).toBe(false);
    expect(biaFromAna).toMatchObject({
      why_context: "Quero compartilhar com amigos",
      why_is_public: true,
      veiled: false,
    });
    expect(biaFromAna.milestones).toHaveLength(3);

    // Bia cannot see Ana's private why_context or private_notes
    const anaFromBia = await (
      await request(bia, `${path}/goals/${anaAnchorId}`)
    ).json();
    expect("private_notes" in anaFromBia.goal).toBe(false);
    expect(anaFromBia.goal.why_context).toBeNull();

    // Filter by member_id
    const onlyBia = await (
      await request(ana, `${path}/goals?member_id=${biaMemberId}`)
    ).json();
    expect(onlyBia.goals).toHaveLength(1);
    expect(onlyBia.goals[0].group_member_id).toBe(biaMemberId);

    // Bia cannot patch Ana's goal
    expect(
      (
        await request(bia, `${path}/goals/${anaAnchorId}`, "PATCH", {
          title: "Tentativa indevida",
        })
      ).status,
    ).toBe(403);

    // Cannot create a second active anchor
    expect(
      (
        await request(ana, `${path}/goals`, "POST", {
          title: "Segunda âncora proibida",
          is_anchor: true,
          measurement_type: "milestones",
          milestones: ["Um", "Dois"],
        })
      ).status,
    ).toBe(409);

    // Cannot archive anchor goal
    expect(
      (
        await request(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(409);

    // Create 3 secondary goals + race 2 requests for the 5th active slot
    for (let i = 1; i <= 3; i++) {
      const created = await request(ana, `${path}/goals`, "POST", {
        title: `Meta secundária ${i}`,
        measurement_type: "numeric",
        direction: "decrease",
        baseline_value: 100,
        target_value: 50,
        unit: "pontos",
      });
      expect(created.status).toBe(201);
    }

    const race = await Promise.all([
      request(ana, `${path}/goals`, "POST", {
        title: "Quinta meta A",
        measurement_type: "milestones",
        milestones: ["Etapa 1", "Etapa 2"],
      }),
      request(ana, `${path}/goals`, "POST", {
        title: "Quinta meta B",
        measurement_type: "milestones",
        milestones: ["Etapa 1", "Etapa 2"],
      }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    const winnerGoal = (await race.find((r) => r.status === 201)!.json()).goal;

    // Invalid unit on milestone goal -> 400
    expect(
      (
        await request(ana, `${path}/goals/${winnerGoal.id}`, "PATCH", {
          unit: "km",
        })
      ).status,
    ).toBe(400);

    // Toggle why_is_public and update private_notes
    const patched = await request(
      ana,
      `${path}/goals/${anaAnchorId}`,
      "PATCH",
      {
        why_is_public: true,
        private_notes: "Nova anotação particular",
      },
    );
    expect(patched.status).toBe(200);
    const anaVisibleToBia = await (
      await request(bia, `${path}/goals/${anaAnchorId}`)
    ).json();
    expect(anaVisibleToBia.goal.why_context).toBe("Motivo secreto da Ana");
    expect("private_notes" in anaVisibleToBia.goal).toBe(false);

    // Archive secondary goal works and frees slot
    expect(
      (
        await request(ana, `${path}/goals/${winnerGoal.id}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(200);

    // Complete anchor, then edit private_notes (allowed anytime), then promote a secondary to anchor
    expect(
      (
        await request(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          status: "completed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          title: "Não pode alterar título concluída",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          private_notes: "Reflexão após concluir a meta",
        })
      ).status,
    ).toBe(200);

    const anaGoalsAfter = await (
      await request(ana, `${path}/goals?member_id=${anaMemberId}`)
    ).json();
    const activeSecondary = anaGoalsAfter.goals.find(
      (g: { status: string; is_anchor: boolean }) =>
        g.status === "active" && !g.is_anchor,
    );
    const promoted = await request(
      ana,
      `${path}/goals/${activeSecondary.id}`,
      "PATCH",
      { is_anchor: true },
    );
    expect(promoted.status).toBe(200);
    expect((await promoted.json()).goal.is_anchor).toBe(true);
  }, 20000);

  it("veils peer goals during open and grace windows until the viewer submits", async () => {
    const { ana, groupId, path, anaAnchorId, biaAnchorId } =
      await setupActiveGroup();

    // Move cycle #1 into open phase
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE group_id = $1 AND cycle_number = 1`,
      [groupId],
    );

    const listRes = await (await request(ana, `${path}/goals`)).json();
    const anaGoal = listRes.goals.find(
      (g: { id: string }) => g.id === anaAnchorId,
    );
    const biaGoal = listRes.goals.find(
      (g: { id: string }) => g.id === biaAnchorId,
    );

    expect(anaGoal.veiled).toBe(false);
    expect(anaGoal.private_notes).toBe("Treinar terça e quinta cedo");

    expect(biaGoal).toEqual({
      id: biaAnchorId,
      group_member_id: expect.any(String),
      is_anchor: true,
      title: "Lançar aplicativo pessoal",
      veiled: true,
    });
    expect("current_value" in biaGoal).toBe(false);
    expect("milestones" in biaGoal).toBe(false);
    expect("passes_remaining" in biaGoal).toBe(false);

    // Single peer goal endpoint also veils
    const singlePeer = await (
      await request(ana, `${path}/goals/${biaAnchorId}`)
    ).json();
    expect(singlePeer.goal).toEqual(biaGoal);

    // Move cycle #1 into closed phase -> unlocks peer goals
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '4 days',
           closes_at = now() - interval '2 days',
           grace_ends_at = now() - interval '1 hour'
       WHERE group_id = $1 AND cycle_number = 1`,
      [groupId],
    );

    const unlocked = await (
      await request(ana, `${path}/goals/${biaAnchorId}`)
    ).json();
    expect(unlocked.goal.veiled).toBe(false);
    expect(unlocked.goal.milestones).toHaveLength(3);
  }, 20000);
});
