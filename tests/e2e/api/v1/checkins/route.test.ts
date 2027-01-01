import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { scheduleNextCycle } from "@/models/cycle";
import { firstEligibleCycleForGroupSQL } from "@/models/group-calendar";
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

let server: TestServer;
const req = (cookie: string, path: string, method = "GET", body?: unknown) =>
  apiRequest(server.baseUrl, cookie, path, method, body);

const sensitiveSecondary = {
  title: "META_SENSIVEL_NAO_VAZAR_EMAIL",
  measurement_type: "numeric",
  direction: "decrease",
  baseline_value: 100,
  target_value: 0,
  unit: "unidades",
};

describe("Cycles, check-ins, mural, reactions, and comments APIs", () => {
  beforeAll(async () => {
    server = await startTestServer();
    await migrateTestDatabase(server.baseUrl);
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  beforeEach(async () => {
    await clearMailbox();
    await queryTestDatabase(
      "DELETE FROM notification_outbox; DELETE FROM cron_locks; DELETE FROM groups; DELETE FROM users; DELETE FROM magic_links; DELETE FROM rate_limits;",
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("enforces BeReal lock, selective help bypass, comment isolation, help email idempotency/privacy, and cross-group isolation", async () => {
    const {
      ana,
      bia,
      groupId,
      path,
      inviteCode,
      cycle1,
      anaAnchorId,
      anaSecId,
      biaAnchorId,
    } = await createStartedGroup(server.baseUrl, {
      groupName: "Aliança 2027",
      anaSecondary: sensitiveSecondary,
    });

    expect(cycle1.cycle_number).toBe(1);
    expect(cycle1.phase).toBe("scheduled");

    // Cross-group isolation across Sprint 3 routes
    const otherOwner = await loginUser(server.baseUrl, "other-owner");
    await req(otherOwner, "groups", "POST", {
      name: "Grupo Isolado",
      user_name: "Diego",
    });
    expect((await req(otherOwner, `${path}/cycles`)).status).toBe(403);
    expect(
      (await req(otherOwner, `${path}/cycles/${cycle1.id}/mural`)).status,
    ).toBe(403);
    expect(
      (await req(otherOwner, `${path}/cycles/${cycle1.id}/check-in`)).status,
    ).toBe(403);

    // Cannot submit check-in while scheduled
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Corri três vezes nesta quinzena inicial.",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
            { goal_id: anaSecId!, status: "breather" },
          ],
        })
      ).status,
    ).toBe(403);

    // Open cycle #1
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE id = $1`,
      [cycle1.id],
    );

    // Late joiner gets first_eligible_cycle_number = 2 and cannot submit in cycle #1
    const caio = await loginUser(server.baseUrl, "caio");
    await req(caio, `invites/${inviteCode}`, "POST");
    const caioForm = await (await req(caio, `${path}/onboarding`)).json();
    const caioOnboard = await (
      await req(caio, `${path}/onboarding`, "POST", {
        membership_id: caioForm.membership.id,
        name: "Caio",
        terms_accepted: true,
        anchor_goal: {
          title: "Estudar violão",
          measurement_type: "numeric",
          direction: "increase",
          baseline_value: 0,
          target_value: 50,
          unit: "aulas",
        },
        letter_content: "Quero tocar músicas inteiras até dezembro.",
      })
    ).json();
    expect(caioOnboard.membership.first_eligible_cycle_number).toBe(2);
    expect(
      (
        await req(caio, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: caioOnboard.anchor_goal_id,
              status: "on_track",
              reported_value: 2,
              past_14_days: "Estudei acordes básicos em duas aulas.",
              next_14_days: "Praticar vinte minutos três vezes na semana.",
            },
          ],
        })
      ).status,
    ).toBe(403);

    // Validation: short text, missing goal, foreign goal
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Curto",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
            { goal_id: anaSecId!, status: "breather" },
          ],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Tentativa usando meta de outro membro do grupo.",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
            { goal_id: anaSecId!, status: "breather" },
          ],
        })
      ).status,
    ).toBe(400);

    await clearMailbox();

    // Concurrent check-in submissions serialize cleanly: one 201, one 409
    const anaPayload = {
      entries: [
        {
          goal_id: anaAnchorId,
          status: "on_track",
          reported_value: 24.5,
          past_14_days: "Corri três vezes nesta quinzena e segui o plano.",
          next_14_days: "Fazer três treinos de cinco quilômetros na semana.",
        },
        {
          goal_id: anaSecId!,
          status: "stuck",
          reported_value: 95,
          past_14_days: "Travei na organização desta meta secundária hoje.",
          requested_help: true,
        },
      ],
    };
    const submitRace = await Promise.all([
      req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", anaPayload),
      req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", anaPayload),
    ]);
    expect(submitRace.map((r) => r.status).sort()).toEqual([201, 409]);
    const anaCheckIn = (await submitRace.find((r) => r.status === 201)!.json())
      .check_in;
    const anchorEntry = anaCheckIn.entries.find(
      (e: { goal_id: string }) => e.goal_id === anaAnchorId,
    );
    const helpEntry = anaCheckIn.entries.find(
      (e: { goal_id: string }) => e.goal_id === anaSecId,
    );

    // Help request email sent to peers (Bia & Caio) and NEVER leaks goal.title
    const emails = await listEmails();
    expect(emails.length).toBe(2);
    for (const msg of emails) {
      expect(msg.subject).toBe("Pedido de apoio no Aliança");
      expect(msg.subject).not.toContain("META_SENSIVEL_NAO_VAZAR_EMAIL");
      expect(msg.text).not.toContain("META_SENSIVEL_NAO_VAZAR_EMAIL");
      expect(msg.html).not.toContain("META_SENSIVEL_NAO_VAZAR_EMAIL");
      expect(msg.text).toContain("Ana pediu apoio do grupo Aliança 2027");
    }

    // Toggle requested_help true -> false -> true does NOT send duplicate help emails (help_notified_at)
    await clearMailbox();
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            anaPayload.entries[0],
            { ...anaPayload.entries[1], requested_help: false },
          ],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: anaPayload.entries,
        })
      ).status,
    ).toBe(200);
    expect(await listEmails()).toHaveLength(0);

    // Ana posts a top-level comment and a comment on her own on_track anchor entry
    expect(
      (
        await req(ana, `${path}/check-ins/${anaCheckIn.id}/comments`, "POST", {
          body: "Comentário geral sobre minha quinzena.",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(ana, `${path}/check-ins/${anaCheckIn.id}/comments`, "POST", {
          body: "Detalhe privado da meta âncora que nunca deve vazar.",
          check_in_entry_id: anchorEntry.id,
        })
      ).status,
    ).toBe(201);

    // Even if Ana later edits her on_track anchor entry to stuck+help, the earlier comment (is_help_reply=false) stays hidden from veiled peers!
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "stuck",
              reported_value: 24.5,
              past_14_days: "Travei depois na meta âncora e pedi ajuda agora.",
              requested_help: true,
            },
            anaPayload.entries[1],
          ],
        })
      ).status,
    ).toBe(200);

    const veiledMural = await (
      await req(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(veiledMural.check_ins[0].veiled).toBe(true);
    expect(veiledMural.check_ins[0].comments).toEqual([]);

    // Revert anchor back to on_track so only secondary is help
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: anaPayload.entries,
        })
      ).status,
    ).toBe(200);

    const veiledOneHelp = await (
      await req(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(veiledOneHelp.viewer.submitted).toBe(false);
    expect(veiledOneHelp.presence).toHaveLength(2);
    expect(veiledOneHelp.check_ins[0].entries).toHaveLength(1);
    expect(veiledOneHelp.check_ins[0].entries[0].id).toBe(helpEntry.id);

    // Bia CANNOT post top-level comment or comment on hidden anchor while veiled
    expect(
      (
        await req(bia, `${path}/check-ins/${anaCheckIn.id}/comments`, "POST", {
          body: "Tentando comentar no geral antes de enviar",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req(bia, `${path}/check-ins/${anaCheckIn.id}/comments`, "POST", {
          body: "Tentando comentar na meta oculta",
          check_in_entry_id: anchorEntry.id,
        })
      ).status,
    ).toBe(403);

    // Bia CAN comment on the help entry and react
    expect(
      (
        await req(bia, `${path}/check-ins/${anaCheckIn.id}/comments`, "POST", {
          body: "Vamos dividir em passos menores essa semana.",
          check_in_entry_id: helpEntry.id,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(bia, `${path}/check-ins/${anaCheckIn.id}/reactions`, "POST", {
          kind: "apoio",
        })
      ).status,
    ).toBe(201);

    const veiledAfterHelp = await (
      await req(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(veiledAfterHelp.check_ins[0].comments).toHaveLength(1);
    expect(veiledAfterHelp.check_ins[0].comments[0].check_in_entry_id).toBe(
      helpEntry.id,
    );

    expect(
      (
        await req(
          bia,
          `${path}/check-ins/${anaCheckIn.id}/reactions/apoio`,
          "DELETE",
        )
      ).status,
    ).toBe(200);

    // Bia submits during GRACE -> unlocks mural completely
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '3 days',
           closes_at = now() - interval '1 hour',
           grace_ends_at = now() + interval '12 hours'
       WHERE id = $1`,
      [cycle1.id],
    );

    const biaForm = await (
      await req(bia, `${path}/cycles/${cycle1.id}/check-in`)
    ).json();
    const firstMilestoneId = biaForm.goals[0].milestones[0].id as string;
    const biaSubmit = await req(
      bia,
      `${path}/cycles/${cycle1.id}/check-in`,
      "POST",
      {
        entries: [
          {
            goal_id: biaAnchorId,
            status: "on_track",
            completed_milestone_ids: [firstMilestoneId],
            past_14_days:
              "Escrevi o rascunho completo dos primeiros capítulos.",
            next_14_days: "Revisar os três capítulos iniciais com atenção.",
          },
        ],
      },
    );
    expect(biaSubmit.status).toBe(201);
    const biaSubmitted = (await biaSubmit.json()).check_in;
    expect(biaSubmitted.submitted_in_grace).toBe(true);
    expect(biaSubmitted.entries[0].completed_milestones).toHaveLength(1);

    // Commenting with check_in_entry_id from another check-in returns 404
    expect(
      (
        await req(
          bia,
          `${path}/check-ins/${biaSubmitted.id}/comments`,
          "POST",
          {
            body: "Entrada de outro check-in",
            check_in_entry_id: helpEntry.id,
          },
        )
      ).status,
    ).toBe(404);

    // Unlocked mural shows all entries and all 3 comments
    const unlockedMural = await (
      await req(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    const anaCard = unlockedMural.check_ins.find(
      (c: { id: string }) => c.id === anaCheckIn.id,
    );
    expect(anaCard.veiled).toBe(false);
    expect(anaCard.entries).toHaveLength(2);
    expect(anaCard.comments).toHaveLength(3);

    // Caio (veiled, no help entry on Bia's card) cannot react to Bia's check-in
    expect(
      (
        await req(
          caio,
          `${path}/check-ins/${biaSubmitted.id}/reactions`,
          "POST",
          {
            kind: "forca",
          },
        )
      ).status,
    ).toBe(403);

    // Ana leaves after submitting -> presence stays consistent with check_ins
    expect((await req(ana, `${path}/membership`, "DELETE")).status).toBe(200);
    const muralAfterLeave = await (
      await req(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(
      muralAfterLeave.presence.filter(
        (p: { submitted: boolean }) => p.submitted,
      ),
    ).toHaveLength(2);

    // After group ends_at, social mutations are rejected with 409
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 minute' WHERE id = $1",
      [groupId],
    );
    expect(
      (
        await req(
          bia,
          `${path}/check-ins/${biaSubmitted.id}/reactions`,
          "POST",
          {
            kind: "apoio",
          },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await req(
          bia,
          `${path}/check-ins/${biaSubmitted.id}/comments`,
          "POST",
          {
            body: "Comentário após o encerramento",
          },
        )
      ).status,
    ).toBe(409);
  }, 25000);

  it("enforces 5-goal cap on reopen, blocks PATCH /goals status change during open check-in, preserves omitted milestones, enforces 3-pass limit, and inherits commitment memory", async () => {
    const {
      ana,
      bia,
      groupId,
      path,
      cycle1,
      anaAnchorId,
      anaSecId,
      biaAnchorId,
    } = await createStartedGroup(server.baseUrl, {
      anaSecondary: sensitiveSecondary,
    });

    // Bring Ana up to 5 active goals (anchor + 4 secondaries)
    const extraGoalIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const created = await (
        await req(ana, `${path}/goals`, "POST", {
          title: `Meta extra ${i}`,
          measurement_type: "numeric",
          direction: "increase",
          baseline_value: 0,
          target_value: 10,
          unit: "vezes",
        })
      ).json();
      extraGoalIds.push(created.goal.id as string);
    }

    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE id = $1`,
      [cycle1.id],
    );

    // Ana submits cycle #1: completes anaSecId (drops to 4 active), uses breather on extra[0]
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 30,
              past_14_days:
                "Completei trinta quilômetros nesta primeira quinzena.",
              next_14_days:
                "Chegar a sessenta quilômetros acumulados no próximo ciclo.",
            },
            {
              goal_id: anaSecId!,
              status: "completed",
              reported_value: 0,
              past_14_days: "Concluí toda a meta secundária logo no início.",
            },
            { goal_id: extraGoalIds[0], status: "breather" },
            {
              goal_id: extraGoalIds[1],
              status: "on_track",
              reported_value: 2,
              past_14_days: "Fiz duas repetições completas nesta quinzena.",
              next_14_days: "Fazer mais duas repetições nas próximas semanas.",
            },
            {
              goal_id: extraGoalIds[2],
              status: "on_track",
              reported_value: 3,
              past_14_days: "Fiz três repetições completas nesta quinzena.",
              next_14_days: "Fazer mais três repetições nas próximas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(201);

    // Archiving or completing a goal via PATCH /goals while it is in an open check-in returns 409
    expect(
      (
        await req(ana, `${path}/goals/${extraGoalIds[1]}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await req(ana, `${path}/goals/${extraGoalIds[1]}`, "PATCH", {
          status: "completed",
        })
      ).status,
    ).toBe(409);

    // Create a 5th active goal now that anaSecId was completed
    const sixth = await (
      await req(ana, `${path}/goals`, "POST", {
        title: "Sexta meta substituta",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 20,
        unit: "itens",
      })
    ).json();

    // Attempting to reopen anaSecId via PATCH /check-in while keeping 5 others active -> 409!
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 30,
              past_14_days:
                "Completei trinta quilômetros nesta primeira quinzena.",
              next_14_days:
                "Chegar a sessenta quilômetros acumulados no próximo ciclo.",
            },
            {
              goal_id: anaSecId!,
              status: "on_track",
              reported_value: 10,
              past_14_days:
                "Tentando reabrir para ficar com seis metas ativas.",
              next_14_days: "Manter seis metas ativas violando o limite.",
            },
            { goal_id: extraGoalIds[0], status: "breather" },
            {
              goal_id: extraGoalIds[1],
              status: "on_track",
              reported_value: 2,
              past_14_days: "Fiz duas repetições completas nesta quinzena.",
              next_14_days: "Fazer mais duas repetições nas próximas semanas.",
            },
            {
              goal_id: extraGoalIds[2],
              status: "on_track",
              reported_value: 3,
              past_14_days: "Fiz três repetições completas nesta quinzena.",
              next_14_days: "Fazer mais três repetições nas próximas semanas.",
            },
            {
              goal_id: sixth.goal.id,
              status: "on_track",
              reported_value: 1,
              past_14_days: "Iniciei a sexta meta ativa logo após criar.",
              next_14_days: "Avançar dois itens na próxima quinzena.",
            },
          ],
        })
      ).status,
    ).toBe(409);

    // Bia checks milestone #1 in cycle #1, then edits text WITHOUT passing completed_milestone_ids -> milestone #1 is preserved!
    const biaForm1 = await (
      await req(bia, `${path}/cycles/${cycle1.id}/check-in`)
    ).json();
    const [m1, m2] = biaForm1.goals[0].milestones.map(
      (m: { id: string }) => m.id,
    );
    expect(
      (
        await req(bia, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              completed_milestone_ids: [m1],
              past_14_days: "Concluí a primeira etapa do livro nesta quinzena.",
              next_14_days:
                "Avançar na segunda etapa durante os próximos dias.",
            },
          ],
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(bia, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              past_14_days:
                "Corrigi apenas o texto sem perder o marco marcado.",
              next_14_days:
                "Avançar na segunda etapa durante os próximos dias.",
            },
          ],
        })
      ).status,
    ).toBe(200);
    let biaGoal = (
      await (await req(bia, `${path}/goals/${biaAnchorId}`)).json()
    ).goal;
    expect(biaGoal.milestones[0].completed_at).toEqual(expect.any(String));

    // Close cycle #1 -> editing frozen (403)
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '4 days',
           closes_at = now() - interval '2 days',
           grace_ends_at = now() - interval '1 minute'
       WHERE id = $1`,
      [cycle1.id],
    );
    expect(
      (
        await req(bia, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [{ goal_id: biaAnchorId, status: "breather" }],
        })
      ).status,
    ).toBe(403);

    // Cycle #2: Bia cannot resubmit milestone #1 from cycle #1 (409), and can check #2 while #1 stays immutable
    const createCycle = async (num: number, open: boolean) =>
      (
        await queryTestDatabase<{ id: string }>(
          `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
           VALUES ($1, $2, ${
             open
               ? "now() - interval '1 hour', now() + interval '1 day', now() + interval '2 days'"
               : "now() + interval '10 days', now() + interval '12 days', now() + interval '13 days'"
           })
           RETURNING id`,
          [groupId, num],
        )
      ).rows[0];

    const c2 = await createCycle(2, true);
    expect(
      (
        await req(bia, `${path}/cycles/${c2.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              completed_milestone_ids: [m1],
              past_14_days: "Tentando reenviar marco já concluído no ciclo 1.",
              next_14_days: "Seguir para o próximo marco na quinzena seguinte.",
            },
          ],
        })
      ).status,
    ).toBe(409);

    // Exhaust all 3 breather passes on Bia's anchor across cycles 2, 3, 4 -> 4th breather in cycle 5 returns 409!
    for (const cycleId of [
      c2.id,
      (await createCycle(3, true)).id,
      (await createCycle(4, true)).id,
    ]) {
      expect(
        (
          await req(bia, `${path}/cycles/${cycleId}/check-in`, "POST", {
            entries: [{ goal_id: biaAnchorId, status: "breather" }],
          })
        ).status,
      ).toBe(201);
    }

    const c5 = await createCycle(5, true);
    expect(
      (
        await req(bia, `${path}/cycles/${c5.id}/check-in`, "POST", {
          entries: [{ goal_id: biaAnchorId, status: "breather" }],
        })
      ).status,
    ).toBe(409);

    // Cycle #5 still inherits Bia's last valid commitment from cycle #1 across 3 breathers!
    const form5 = await (
      await req(bia, `${path}/cycles/${c5.id}/check-in`)
    ).json();
    expect(form5.goals[0].previous_commitment).toMatchObject({
      cycle_number: 1,
      text: "Avançar na segunda etapa durante os próximos dias.",
    });

    // Submitting on_track in cycle #5 with m2 keeps m1 intact
    expect(
      (
        await req(bia, `${path}/cycles/${c5.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              completed_milestone_ids: [m2],
              past_14_days: "Retomei o ritmo e concluí a segunda etapa agora.",
              next_14_days: "Finalizar a publicação na próxima quinzena.",
            },
          ],
        })
      ).status,
    ).toBe(201);
    biaGoal = (await (await req(bia, `${path}/goals/${biaAnchorId}`)).json())
      .goal;
    expect(biaGoal.milestones[0].completed_at).toEqual(expect.any(String));
    expect(biaGoal.milestones[1].completed_at).toEqual(expect.any(String));

    // Completing anchor in check-in, promoting a secondary, and trying to reopen old anchor -> 409
    const biaSec = await (
      await req(bia, `${path}/goals`, "POST", {
        title: "Nova candidata a âncora",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 10,
        unit: "capítulos",
      })
    ).json();
    expect(
      (
        await req(bia, `${path}/cycles/${c5.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "completed",
              past_14_days: "Finalizei o livro inteiro nesta quinzena aberta.",
            },
            {
              goal_id: biaSec.goal.id,
              status: "on_track",
              reported_value: 1,
              past_14_days: "Comecei o primeiro capítulo da nova meta hoje.",
              next_14_days:
                "Escrever mais dois capítulos nas próximas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(bia, `${path}/goals/${biaSec.goal.id}`, "PATCH", {
          is_anchor: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(bia, `${path}/cycles/${c5.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              past_14_days:
                "Tentando reabrir antiga âncora após promover outra.",
              next_14_days: "Duas âncoras simultâneas devem ser proibidas.",
            },
            {
              goal_id: biaSec.goal.id,
              status: "on_track",
              reported_value: 1,
              past_14_days: "Comecei o primeiro capítulo da nova meta hoje.",
              next_14_days:
                "Escrever mais dois capítulos nas próximas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(409);
  }, 25000);

  it("preserves wall-clock local hours across DST and aligns late-joiner eligibility with cycle #1 opens_at", async () => {
    const ana = await loginUser(server.baseUrl, "dst");
    const created = await (
      await req(ana, "groups", "POST", {
        name: "DST Check",
        user_name: "Ana",
        timezone: "America/New_York",
        ends_at: "2027-12-31",
      })
    ).json();
    const groupId = created.group.id as string;

    // Group started Fri 2027-01-08 19:00 EST (2027-01-09T00:00:00Z), so Cycle #1 opens Fri 2027-01-15 18:00 EST (23:00Z)
    // and Cycle #2 opens Fri 2027-01-29 18:00 EST (23:00Z).
    await queryTestDatabase(
      `UPDATE groups SET status = 'active', started_at = '2027-01-09T00:00:00Z' WHERE id = $1`,
      [groupId],
    );
    await queryTestDatabase(
      `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
       VALUES ($1, 1, '2027-01-15T23:00:00Z', '2027-01-18T05:00:00Z', '2027-01-19T05:00:00Z')`,
      [groupId],
    );

    // Late joiner activating on Jan 22 19:30 EST (after cycle #1 closed, 7 days before cycle #2 opens) gets cycle #2!
    const eligibleBeforeC2 = await queryTestDatabase<{ eligible: number }>(
      `SELECT ${firstEligibleCycleForGroupSQL} AS eligible
       FROM groups g CROSS JOIN (SELECT '2027-01-23T00:30:00Z'::timestamptz AS activation_time) clock
       WHERE g.id = $1`,
      [groupId],
    );
    expect(eligibleBeforeC2.rows[0].eligible).toBe(2);

    // Activating at Jan 29 18:00 EST (exact opening of cycle #2) gets cycle #3
    const eligibleAtC2Open = await queryTestDatabase<{ eligible: number }>(
      `SELECT ${firstEligibleCycleForGroupSQL} AS eligible
       FROM groups g CROSS JOIN (SELECT '2027-01-29T23:00:00Z'::timestamptz AS activation_time) clock
       WHERE g.id = $1`,
      [groupId],
    );
    expect(eligibleAtC2Open.rows[0].eligible).toBe(3);

    const client = new Client(getTestEnvironment().database);
    await client.connect();
    let premature;
    let next;
    try {
      // Latest cycle #1 is still in 2027 (grace_ends_at > now) -> must NOT schedule cycle #2 prematurely
      premature = await scheduleNextCycle(client, groupId);
      // DST spring-forward check: move cycle #1 into past (Fri 2026-03-06 18:00 EST -> Fri 2026-03-20 18:00 EDT)
      await client.query(
        `UPDATE check_in_cycles
         SET opens_at = '2026-03-06T23:00:00Z',
             closes_at = '2026-03-09T04:00:00Z',
             grace_ends_at = '2026-03-10T04:00:00Z'
         WHERE group_id = $1 AND cycle_number = 1`,
        [groupId],
      );
      next = await scheduleNextCycle(client, groupId);
    } finally {
      await client.end();
    }
    expect(premature).toBeNull();
    expect(next).not.toBeNull();
    expect(next!.cycle_number).toBe(2);
    // Fri 2026-03-20 18:00 EDT (UTC-4 = 22:00Z)
    expect(next!.opens_at.toISOString()).toBe("2026-03-20T22:00:00.000Z");
    expect(next!.closes_at.toISOString()).toBe("2026-03-23T04:00:00.000Z");
    expect(next!.grace_ends_at.toISOString()).toBe("2026-03-24T04:00:00.000Z");
  });

  it("handles preparing member 403, dual-anchor reopen 409, atomic anchor swap, numeric rollback, archived check-in history, and concurrent comment cap", async () => {
    const {
      ana,
      bia,
      path,
      inviteCode,
      cycle1,
      anaMemberId,
      anaAnchorId,
      anaSecId,
    } = await createStartedGroup(server.baseUrl, {
      anaSecondary: sensitiveSecondary,
    });

    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE id = $1`,
      [cycle1.id],
    );

    // M1: Preparing member always gets 403 on POST/PATCH check-in (never 404/409 oracle)
    const prep = await loginUser(server.baseUrl, "prep");
    await req(prep, `invites/${inviteCode}`, "POST");
    const randomCycleId = "00000000-0000-4000-8000-000000000099";
    for (const targetCycle of [cycle1.id, randomCycleId]) {
      for (const method of ["POST", "PATCH"] as const) {
        expect(
          (
            await req(prep, `${path}/cycles/${targetCycle}/check-in`, method, {
              entries: [{ goal_id: anaAnchorId, status: "breather" }],
            })
          ).status,
        ).toBe(403);
      }
    }

    // Submit initial check-in completing Anchor A1 and reporting value 50 on secondary
    const submitted = await req(
      ana,
      `${path}/cycles/${cycle1.id}/check-in`,
      "POST",
      {
        entries: [
          {
            goal_id: anaAnchorId,
            status: "completed",
            reported_value: 300,
            past_14_days: "Completei os trezentos quilômetros da meta âncora.",
          },
          {
            goal_id: anaSecId!,
            status: "on_track",
            reported_value: 50,
            past_14_days: "Reduzi cinquenta unidades na meta secundária hoje.",
            next_14_days: "Reduzir mais vinte unidades nas próximas semanas.",
          },
        ],
      },
    );
    expect(submitted.status).toBe(201);
    const anaCheckInId = (await submitted.json()).check_in.id as string;

    // Numeric rollback on edit: switching secondary to breather reverts current_value to baseline 100
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "completed",
              reported_value: 300,
              past_14_days:
                "Completei os trezentos quilômetros da meta âncora.",
            },
            { goal_id: anaSecId!, status: "breather" },
          ],
        })
      ).status,
    ).toBe(200);
    const secAfterBreather = (
      await (await req(ana, `${path}/goals/${anaSecId}`)).json()
    ).goal;
    expect(secAfterBreather.current_value).toBe(100);

    // Create a second anchor A2 while A1 is completed
    const a2 = (
      await (
        await req(ana, `${path}/goals`, "POST", {
          title: "Nova âncora A2",
          is_anchor: true,
          measurement_type: "numeric",
          direction: "increase",
          baseline_value: 0,
          target_value: 100,
          unit: "horas",
        })
      ).json()
    ).goal;

    // A1 Case 1: Complete both A1 and A2, then attempt to reopen BOTH -> 409 (never 500!)
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "completed",
              reported_value: 300,
              past_14_days:
                "Completei os trezentos quilômetros da meta âncora.",
            },
            { goal_id: anaSecId!, status: "breather" },
            {
              goal_id: a2.id,
              status: "completed",
              reported_value: 100,
              past_14_days:
                "Completei cem horas da segunda meta âncora também.",
            },
          ],
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 200,
              past_14_days:
                "Tentando reabrir a primeira âncora junto da segunda.",
              next_14_days: "Duas âncoras simultâneas devem retornar 409 aqui.",
            },
            { goal_id: anaSecId!, status: "breather" },
            {
              goal_id: a2.id,
              status: "on_track",
              reported_value: 50,
              past_14_days:
                "Tentando reabrir a segunda âncora junto da primeira.",
              next_14_days: "Duas âncoras simultâneas devem retornar 409 aqui.",
            },
          ],
        })
      ).status,
    ).toBe(409);

    // A1 Case 2: Atomic swap — reopen A2 while A1 is completed, then swap (complete A2 & reopen A1) in one PATCH -> 200!
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "completed",
              reported_value: 300,
              past_14_days:
                "Completei os trezentos quilômetros da meta âncora.",
            },
            { goal_id: anaSecId!, status: "breather" },
            {
              goal_id: a2.id,
              status: "on_track",
              reported_value: 50,
              past_14_days: "Mantendo apenas a segunda âncora ativa agora.",
              next_14_days: "Avançar mais dez horas nas próximas duas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 250,
              past_14_days: "Reabrindo A1 enquanto concluo A2 na mesma edição.",
              next_14_days: "Completar os cinquenta quilômetros finais logo.",
            },
            { goal_id: anaSecId!, status: "breather" },
            {
              goal_id: a2.id,
              status: "completed",
              reported_value: 100,
              past_14_days:
                "Concluindo A2 atomicamente ao reabrir a âncora A1.",
            },
          ],
        })
      ).status,
    ).toBe(200);

    // A2: Concurrent comments racing for the 200th comment slot serialize cleanly ([201, 409])
    await queryTestDatabase(
      `INSERT INTO check_in_comments (check_in_id, group_member_id, body)
       SELECT $1, $2, 'Comentário ' || n FROM generate_series(1, 199) AS n`,
      [anaCheckInId, anaMemberId],
    );
    const commentRace = await Promise.all([
      req(ana, `${path}/check-ins/${anaCheckInId}/comments`, "POST", {
        body: "Comentário 200 A",
      }),
      req(ana, `${path}/check-ins/${anaCheckInId}/comments`, "POST", {
        body: "Comentário 200 B",
      }),
    ]);
    expect(commentRace.map((r) => r.status).sort()).toEqual([201, 409]);

    // M5: Close cycle #1, archive secondary goal, and verify GET /check-in still returns its entry in check_in.entries
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '4 days',
           closes_at = now() - interval '2 days',
           grace_ends_at = now() - interval '1 minute'
       WHERE id = $1`,
      [cycle1.id],
    );
    expect(
      (
        await req(ana, `${path}/goals/${anaSecId}`, "PATCH", {
          status: "archived",
        })
      ).status,
    ).toBe(200);
    const closedForm = await (
      await req(ana, `${path}/cycles/${cycle1.id}/check-in`)
    ).json();
    expect(
      closedForm.check_in.entries.some(
        (e: { goal_id: string }) => e.goal_id === anaSecId,
      ),
    ).toBe(true);
    expect(bia).toBeTruthy();
  }, 25000);
});
