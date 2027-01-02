import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiRequest, createStartedGroup, loginUser } from "@/tests/helpers/api";
import { queryTestDatabase } from "@/tests/helpers/database";
import { clearMailbox } from "@/tests/helpers/email";
import { migrateTestDatabase } from "@/tests/helpers/migrations";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

let server: TestServer;
const req = (cookie: string, path: string, method = "GET", body?: unknown) =>
  apiRequest(server.baseUrl, cookie, path, method, body);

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

  it("enforces privacy, CRUD rules, active goal limits, anchor invariants, last-goal protection, and cross-group isolation", async () => {
    const {
      ana,
      bia,
      groupId,
      path,
      inviteCode,
      anaMemberId,
      biaMemberId,
      anaAnchorId,
      biaAnchorId,
    } = await createStartedGroup(server.baseUrl);

    // Unauthenticated, preparing, and cross-group isolation
    expect((await req("", `${path}/goals`)).status).toBe(401);
    const preparing = await loginUser(server.baseUrl, "prep");
    await req(preparing, `invites/${inviteCode}`, "POST");
    expect((await req(preparing, `${path}/goals`)).status).toBe(403);
    expect(
      (
        await req(preparing, `${path}/goals`, "POST", {
          title: "Meta prematura",
          measurement_type: "milestones",
          milestones: ["A", "B"],
        })
      ).status,
    ).toBe(403);

    const otherOwner = await loginUser(server.baseUrl, "other-owner");
    await req(otherOwner, "groups", "POST", {
      name: "Outro Grupo",
      user_name: "Diego",
    });
    expect((await req(otherOwner, `${path}/goals`)).status).toBe(403);
    expect((await req(otherOwner, `${path}/goals/${anaAnchorId}`)).status).toBe(
      403,
    );

    // Scheduled phase: unlocked peer projection strips private_notes and respects why_is_public
    const anaGoalsBody = await (await req(ana, `${path}/goals`)).json();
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
      await req(bia, `${path}/goals/${anaAnchorId}`)
    ).json();
    expect("private_notes" in anaFromBia.goal).toBe(false);
    expect(anaFromBia.goal.why_context).toBeNull();

    // Filter by member_id
    const onlyBia = await (
      await req(ana, `${path}/goals?member_id=${biaMemberId}`)
    ).json();
    expect(onlyBia.goals).toHaveLength(1);
    expect(onlyBia.goals[0].group_member_id).toBe(biaMemberId);

    // Bia cannot patch Ana's goal
    expect(
      (
        await req(bia, `${path}/goals/${anaAnchorId}`, "PATCH", {
          title: "Tentativa indevida",
        })
      ).status,
    ).toBe(403);

    // Cannot create a second active anchor or archive anchor
    expect(
      (
        await req(ana, `${path}/goals`, "POST", {
          title: "Segunda âncora proibida",
          is_anchor: true,
          measurement_type: "milestones",
          milestones: ["Um", "Dois"],
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await req(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(409);

    // Create 3 secondary goals + race 2 requests for the 5th active slot
    for (let i = 1; i <= 3; i++) {
      expect(
        (
          await req(ana, `${path}/goals`, "POST", {
            title: `Meta secundária ${i}`,
            measurement_type: "numeric",
            direction: "decrease",
            baseline_value: 100,
            target_value: 50,
            unit: "pontos",
          })
        ).status,
      ).toBe(201);
    }

    const race = await Promise.all([
      req(ana, `${path}/goals`, "POST", {
        title: "Quinta meta A",
        measurement_type: "milestones",
        milestones: ["Etapa 1", "Etapa 2"],
      }),
      req(ana, `${path}/goals`, "POST", {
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
        await req(ana, `${path}/goals/${winnerGoal.id}`, "PATCH", {
          unit: "km",
        })
      ).status,
    ).toBe(400);

    const anchorPath = `${path}/goals/${anaAnchorId}`;
    for (const change of [
      { title: "Outro objetivo" },
      { unit: "metros" },
      {
        deadline_at: new Date(Date.now() + 86400000 * 3)
          .toISOString()
          .slice(0, 10),
      },
    ]) {
      expect((await req(ana, anchorPath, "PATCH", change)).status).toBe(409);
    }
    // Toggle why_is_public and update private_notes
    expect(
      (
        await req(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          why_is_public: true,
          title: anaOwn.title,
          deadline_at: anaOwn.deadline_at.slice(0, 10),
          unit: anaOwn.unit,
          private_notes: "Nova anotação particular",
        })
      ).status,
    ).toBe(200);
    const anaVisibleToBia = await (
      await req(bia, `${path}/goals/${anaAnchorId}`)
    ).json();
    expect(anaVisibleToBia.goal.why_context).toBe("Motivo secreto da Ana");
    expect("private_notes" in anaVisibleToBia.goal).toBe(false);

    // Archive secondary goal frees slot
    expect(
      (
        await req(ana, `${path}/goals/${winnerGoal.id}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(200);

    // Complete anchor, edit private_notes (allowed anytime), promote a secondary to anchor
    expect(
      (
        await req(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          status: "completed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          title: "Não pode alterar título concluída",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await req(ana, `${path}/goals/${anaAnchorId}`, "PATCH", {
          private_notes: "Reflexão após concluir a meta",
        })
      ).status,
    ).toBe(200);

    const anaGoalsAfter = await (
      await req(ana, `${path}/goals?member_id=${anaMemberId}`)
    ).json();
    const activeSecondary = anaGoalsAfter.goals.find(
      (g: { status: string; is_anchor: boolean }) =>
        g.status === "active" && !g.is_anchor,
    );
    const secondaryPath = `${path}/goals/${activeSecondary.id}`;
    expect(
      (await req(ana, secondaryPath, "PATCH", { title: "Novo título" })).status,
    ).toBe(200);
    expect(
      (
        await req(ana, secondaryPath, "PATCH", {
          is_anchor: true,
          title: "Outro título",
        })
      ).status,
    ).toBe(409);
    const promoted = await req(
      ana,
      `${path}/goals/${activeSecondary.id}`,
      "PATCH",
      { is_anchor: true },
    );
    expect(promoted.status).toBe(200);
    expect((await promoted.json()).goal.is_anchor).toBe(true);
    expect(
      (await req(ana, secondaryPath, "PATCH", { unit: "horas" })).status,
    ).toBe(409);

    // Archiving the last active goal (secondary after completing anchor) is rejected with 409
    const biaSec = await (
      await req(bia, `${path}/goals`, "POST", {
        title: "Última secundária da Bia",
        measurement_type: "milestones",
        milestones: ["Um", "Dois"],
      })
    ).json();
    expect(
      (
        await req(bia, `${path}/goals/${biaAnchorId}`, "PATCH", {
          status: "completed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(bia, `${path}/goals/${biaSec.goal.id}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(409);

    // After ends_at, goal mutations are rejected with 409
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 minute' WHERE id = $1",
      [groupId],
    );
    expect(
      (
        await req(ana, `${path}/goals/${activeSecondary.id}`, "PATCH", {
          private_notes: "Após encerramento",
        })
      ).status,
    ).toBe(409);
  }, 20000);

  it("veils peer goals during open and grace windows even if a future scheduled cycle exists", async () => {
    const {
      ana,
      bia,
      groupId,
      path,
      cycle1,
      biaMemberId,
      anaAnchorId,
      biaAnchorId,
    } = await createStartedGroup(server.baseUrl);

    // Move cycle #1 into open phase AND insert a pre-scheduled cycle #2
    const biaSec1 = await (
      await req(bia, `${path}/goals`, "POST", {
        title: "Primeira secundária da Bia",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 10,
        unit: "itens",
      })
    ).json();
    const biaSec2 = await (
      await req(bia, `${path}/goals`, "POST", {
        title: "Segunda secundária da Bia",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 10,
        unit: "itens",
      })
    ).json();

    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE group_id = $1 AND cycle_number = 1`,
      [groupId],
    );
    await queryTestDatabase(
      `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
       VALUES ($1, 2, now() + interval '14 days', now() + interval '16 days', now() + interval '17 days')`,
      [groupId],
    );

    const beforeOrder = (
      await (await req(ana, `${path}/goals?member_id=${biaMemberId}`)).json()
    ).goals.map((g: { id: string }) => g.id);
    expect(beforeOrder).toEqual([
      biaAnchorId,
      biaSec1.goal.id,
      biaSec2.goal.id,
    ]);

    // Bia completes biaSec1 in cycle #1 while Ana is still veiled -> order must NOT shift!
    expect(
      (
        await req(bia, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              past_14_days: "Avancei bem na estrutura inicial do aplicativo.",
              next_14_days: "Concluir o protótipo nas próximas duas semanas.",
            },
            {
              goal_id: biaSec1.goal.id,
              status: "completed",
              reported_value: 10,
              past_14_days: "Concluí todos os dez itens desta meta secundária.",
            },
            {
              goal_id: biaSec2.goal.id,
              status: "on_track",
              reported_value: 2,
              past_14_days: "Fiz dois itens da segunda meta secundária agora.",
              next_14_days: "Fazer mais três itens nas próximas duas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(201);

    const afterOrderVeiled = (
      await (await req(ana, `${path}/goals?member_id=${biaMemberId}`)).json()
    ).goals.map((g: { id: string }) => g.id);
    expect(afterOrderVeiled).toEqual(beforeOrder);

    const listRes = await (await req(ana, `${path}/goals`)).json();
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

    // Single peer goal endpoint also stays veiled despite future cycle #2
    const singlePeer = await (
      await req(ana, `${path}/goals/${biaAnchorId}`)
    ).json();
    expect(singlePeer.goal).toEqual(biaGoal);

    // Close cycle #1 -> peer goals unlock
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '4 days',
           closes_at = now() - interval '2 days',
           grace_ends_at = now() - interval '1 hour'
       WHERE group_id = $1 AND cycle_number = 1`,
      [groupId],
    );

    const unlocked = await (
      await req(ana, `${path}/goals/${biaAnchorId}`)
    ).json();
    expect(unlocked.goal.veiled).toBe(false);
    expect(unlocked.goal.milestones).toHaveLength(3);
  }, 20000);
});
