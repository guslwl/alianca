import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { scheduleNextCycle } from "@/models/cycle";
import { confirmToken, requestToken } from "@/tests/helpers/auth";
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

async function setupStartedGroup() {
  const ana = await login("ana");
  const bia = await login("bia");

  const created = await (
    await request(ana, "groups", "POST", {
      name: "Aliança 2027",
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
        title: "Correr 200 km no ano",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 200,
        unit: "km",
      },
      letter_content: "Quero manter disciplina e saúde durante todo o ano.",
      hope_note: "Volte para o básico quando travar.",
    })
  ).json();

  const biaForm = await (await request(bia, `${path}/onboarding`)).json();
  const biaOnboard = await (
    await request(bia, `${path}/onboarding`, "POST", {
      membership_id: biaForm.membership.id,
      name: "Bia",
      terms_accepted: true,
      anchor_goal: {
        title: "Publicar livro técnico",
        measurement_type: "milestones",
        milestones: ["Rascunho", "Revisão", "Publicação"],
      },
      letter_content: "Quero terminar o livro com calma e constância.",
    })
  ).json();

  // Add a sensitive secondary goal for Ana to test help request email privacy
  const anaSec = await (
    await request(ana, `${path}/goals`, "POST", {
      title: "META_SENSIVEL_NAO_VAZAR_EMAIL",
      measurement_type: "numeric",
      direction: "decrease",
      baseline_value: 100,
      target_value: 0,
      unit: "unidades",
    })
  ).json();

  expect((await request(ana, `${path}/start`, "POST")).status).toBe(200);

  const cyclesBody = await (await request(ana, `${path}/cycles`)).json();
  const cycle1 = cyclesBody.cycles[0];

  return {
    ana,
    bia,
    groupId,
    path,
    inviteCode: created.invite_code as string,
    cycle1,
    anaAnchorId: anaOnboard.anchor_goal_id as string,
    anaSecId: anaSec.goal.id as string,
    biaAnchorId: biaOnboard.anchor_goal_id as string,
  };
}

describe("Cycles, check-ins, mural, reactions, and comments APIs", () => {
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

  it("creates cycle #1 on start, enforces BeReal lock, selective help bypass, comment isolation, and email privacy", async () => {
    const {
      ana,
      bia,
      path,
      inviteCode,
      cycle1,
      anaAnchorId,
      anaSecId,
      biaAnchorId,
    } = await setupStartedGroup();

    expect(cycle1.cycle_number).toBe(1);
    expect(cycle1.phase).toBe("scheduled");

    // Cannot submit check-in while scheduled
    expect(
      (
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Corri três vezes nesta quinzena inicial.",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
            {
              goal_id: anaSecId,
              status: "breather",
            },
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

    // Late joiner after start gets first_eligible_cycle_number = 2 and cannot submit in cycle #1
    const caio = await login("caio");
    await request(caio, `invites/${inviteCode}`, "POST");
    const caioForm = await (await request(caio, `${path}/onboarding`)).json();
    const caioOnboard = await (
      await request(caio, `${path}/onboarding`, "POST", {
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
        await request(caio, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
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

    // Validation checks: short text, missing goal, invalid requested_help
    expect(
      (
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Curto",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
            { goal_id: anaSecId, status: "breather" },
          ],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 10,
              past_14_days: "Corri três vezes nesta quinzena inicial.",
              next_14_days: "Correr mais quinze quilômetros semana que vem.",
            },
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
          goal_id: anaSecId,
          status: "stuck",
          reported_value: 95,
          past_14_days: "Travei na organização desta meta secundária hoje.",
          requested_help: true,
        },
      ],
    };
    const submitRace = await Promise.all([
      request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", anaPayload),
      request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", anaPayload),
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

    // Ana posts a top-level comment and a comment on her own anchor entry
    expect(
      (
        await request(
          ana,
          `${path}/check-ins/${anaCheckIn.id}/comments`,
          "POST",
          { body: "Comentário geral sobre minha quinzena." },
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await request(
          ana,
          `${path}/check-ins/${anaCheckIn.id}/comments`,
          "POST",
          {
            body: "Detalhe privado da meta âncora.",
            check_in_entry_id: anchorEntry.id,
          },
        )
      ).status,
    ).toBe(201);

    // Bia (not yet submitted) views mural: sees Ana's card VEILED with ONLY the help entry and NO leaked comments!
    const veiledMural = await (
      await request(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(veiledMural.viewer.submitted).toBe(false);
    expect(veiledMural.presence).toHaveLength(2); // Ana + Bia (Caio not eligible for cycle 1)
    expect(veiledMural.check_ins).toHaveLength(1);
    expect(veiledMural.check_ins[0].veiled).toBe(true);
    expect(veiledMural.check_ins[0].entries).toHaveLength(1);
    expect(veiledMural.check_ins[0].entries[0].id).toBe(helpEntry.id);
    expect(veiledMural.check_ins[0].comments).toEqual([]);

    // Bia CANNOT post a top-level comment or comment on Ana's hidden anchor entry while veiled
    expect(
      (
        await request(
          bia,
          `${path}/check-ins/${anaCheckIn.id}/comments`,
          "POST",
          { body: "Tentando comentar no geral antes de enviar" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await request(
          bia,
          `${path}/check-ins/${anaCheckIn.id}/comments`,
          "POST",
          {
            body: "Tentando comentar na meta oculta",
            check_in_entry_id: anchorEntry.id,
          },
        )
      ).status,
    ).toBe(403);

    // Bia CAN comment specifically on Ana's stuck+help entry and react to support her
    const helpReply = await request(
      bia,
      `${path}/check-ins/${anaCheckIn.id}/comments`,
      "POST",
      {
        body: "Vamos dividir em passos menores essa semana.",
        check_in_entry_id: helpEntry.id,
      },
    );
    expect(helpReply.status).toBe(201);

    const reaction = await request(
      bia,
      `${path}/check-ins/${anaCheckIn.id}/reactions`,
      "POST",
      { kind: "apoio" },
    );
    expect(reaction.status).toBe(201);

    const veiledAfterHelp = await (
      await request(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    expect(veiledAfterHelp.check_ins[0].comments).toHaveLength(1);
    expect(veiledAfterHelp.check_ins[0].comments[0].check_in_entry_id).toBe(
      helpEntry.id,
    );

    // Remove reaction works
    expect(
      (
        await request(
          bia,
          `${path}/check-ins/${anaCheckIn.id}/reactions/apoio`,
          "DELETE",
        )
      ).status,
    ).toBe(200);

    // Bia submits her own check-in during GRACE (with a milestone completed) -> mural unlocks!
    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '3 days',
           closes_at = now() - interval '1 hour',
           grace_ends_at = now() + interval '12 hours'
       WHERE id = $1`,
      [cycle1.id],
    );

    const biaForm = await (
      await request(bia, `${path}/cycles/${cycle1.id}/check-in`)
    ).json();
    const firstMilestoneId = biaForm.goals[0].milestones[0].id as string;

    const biaSubmit = await request(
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

    // Now Bia sees Ana's ENTIRE check-in + all 3 comments!
    const unlockedMural = await (
      await request(bia, `${path}/cycles/${cycle1.id}/mural`)
    ).json();
    const anaCard = unlockedMural.check_ins.find(
      (c: { id: string }) => c.id === anaCheckIn.id,
    );
    expect(anaCard.veiled).toBe(false);
    expect(anaCard.entries).toHaveLength(2);
    expect(anaCard.comments).toHaveLength(3);

    // Also verify reacting to a veiled check-in WITHOUT help entry is denied (403)
    // Test with Caio (has not submitted in cycle 1) trying to react to Bia's check-in (no help entry)
    expect(
      (
        await request(
          caio,
          `${path}/check-ins/${biaSubmitted.id}/reactions`,
          "POST",
          { kind: "forca" },
        )
      ).status,
    ).toBe(403);
  }, 25000);

  it("supports reversible edits during open/grace, freezes on close, and inherits commitment memory across cycles", async () => {
    const {
      ana,
      bia,
      groupId,
      path,
      cycle1,
      anaAnchorId,
      anaSecId,
      biaAnchorId,
    } = await setupStartedGroup();

    await queryTestDatabase(
      `UPDATE check_in_cycles
       SET opens_at = now() - interval '1 hour',
           closes_at = now() + interval '1 day',
           grace_ends_at = now() + interval '2 days'
       WHERE id = $1`,
      [cycle1.id],
    );

    // Ana submits cycle #1: anchor on_track (value 30) + secondary breather (uses 1 of 3 passes)
    expect(
      (
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 30,
              past_14_days:
                "Completei trinta quilômetros nesta primeira quinzena.",
              next_14_days: "Manter três treinos semanais sem falhar nenhum.",
            },
            {
              goal_id: anaSecId,
              status: "breather",
            },
          ],
        })
      ).status,
    ).toBe(201);

    let anaSecGoal = (
      await (await request(ana, `${path}/goals/${anaSecId}`)).json()
    ).goal;
    expect(anaSecGoal.passes_remaining).toBe(2);

    // Edit in open window: switch secondary from breather -> completed (refunds pass back to 3), anchor -> breather (reverts current_value to baseline 0, consumes 1 pass)
    const edited = await request(
      ana,
      `${path}/cycles/${cycle1.id}/check-in`,
      "PATCH",
      {
        entries: [
          {
            goal_id: anaAnchorId,
            status: "breather",
          },
          {
            goal_id: anaSecId,
            status: "completed",
            reported_value: 0,
            past_14_days:
              "Consegui zerar toda a meta secundária antes do previsto.",
          },
        ],
      },
    );
    expect(edited.status).toBe(200);
    const editedBody = await edited.json();
    expect(editedBody.check_in.edited_at).toEqual(expect.any(String));

    let anaAnchorGoal = (
      await (await request(ana, `${path}/goals/${anaAnchorId}`)).json()
    ).goal;
    anaSecGoal = (
      await (await request(ana, `${path}/goals/${anaSecId}`)).json()
    ).goal;
    expect(anaAnchorGoal.current_value).toBe(0);
    expect(anaAnchorGoal.passes_remaining).toBe(2);
    expect(anaSecGoal.passes_remaining).toBe(3);
    expect(anaSecGoal.status).toBe("completed");

    // Edit again: revert secondary back to on_track and anchor back to on_track (value 45)
    expect(
      (
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "on_track",
              reported_value: 45,
              past_14_days:
                "Corrigi o registro, corri quarenta e cinco quilômetros.",
              next_14_days:
                "Chegar a sessenta quilômetros acumulados no próximo ciclo.",
            },
            {
              goal_id: anaSecId,
              status: "on_track",
              reported_value: 40,
              past_14_days:
                "Ainda faltam quarenta unidades para encerrar esta meta.",
              next_14_days:
                "Reduzir mais vinte unidades nas próximas duas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(200);

    anaAnchorGoal = (
      await (await request(ana, `${path}/goals/${anaAnchorId}`)).json()
    ).goal;
    anaSecGoal = (
      await (await request(ana, `${path}/goals/${anaSecId}`)).json()
    ).goal;
    expect(anaAnchorGoal.current_value).toBe(45);
    expect(anaAnchorGoal.passes_remaining).toBe(3);
    expect(anaSecGoal.status).toBe("active");
    expect(anaSecGoal.current_value).toBe(40);

    // Bia checks milestone #1 in cycle #1, then edits to swap to milestone #2
    const biaForm1 = await (
      await request(bia, `${path}/cycles/${cycle1.id}/check-in`)
    ).json();
    const [m1, m2] = biaForm1.goals[0].milestones.map(
      (m: { id: string }) => m.id,
    );
    expect(
      (
        await request(bia, `${path}/cycles/${cycle1.id}/check-in`, "POST", {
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
        await request(bia, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            {
              goal_id: biaAnchorId,
              status: "on_track",
              completed_milestone_ids: [m2],
              past_14_days:
                "Ajustei o marco concluído para refletir a revisão.",
              next_14_days:
                "Concluir o rascunho final nas próximas duas semanas.",
            },
          ],
        })
      ).status,
    ).toBe(200);

    const biaGoalAfterSwap = (
      await (await request(bia, `${path}/goals/${biaAnchorId}`)).json()
    ).goal;
    expect(biaGoalAfterSwap.milestones[0].completed_at).toBeNull();
    expect(biaGoalAfterSwap.milestones[1].completed_at).toEqual(
      expect.any(String),
    );

    // Close cycle #1 -> editing is now permanently frozen (403)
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
        await request(ana, `${path}/cycles/${cycle1.id}/check-in`, "PATCH", {
          entries: [
            { goal_id: anaAnchorId, status: "breather" },
            { goal_id: anaSecId, status: "breather" },
          ],
        })
      ).status,
    ).toBe(403);

    // Schedule cycle #2 and cycle #3 to verify commitment memory inheritance across breather
    const c2 = (
      await queryTestDatabase<{ id: string }>(
        `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
         VALUES ($1, 2, now() - interval '1 hour', now() + interval '1 day', now() + interval '2 days')
         RETURNING id`,
        [groupId],
      )
    ).rows[0];

    const form2 = await (
      await request(ana, `${path}/cycles/${c2.id}/check-in`)
    ).json();
    const anchorForm2 = form2.goals.find(
      (g: { id: string }) => g.id === anaAnchorId,
    );
    expect(anchorForm2.previous_commitment).toMatchObject({
      cycle_number: 1,
      text: "Chegar a sessenta quilômetros acumulados no próximo ciclo.",
    });

    // Submit breather in cycle #2 (no new next_14_days)
    expect(
      (
        await request(ana, `${path}/cycles/${c2.id}/check-in`, "POST", {
          entries: [
            { goal_id: anaAnchorId, status: "breather" },
            { goal_id: anaSecId, status: "breather" },
          ],
        })
      ).status,
    ).toBe(201);

    const c3 = (
      await queryTestDatabase<{ id: string }>(
        `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
         VALUES ($1, 3, now() + interval '10 days', now() + interval '12 days', now() + interval '13 days')
         RETURNING id`,
        [groupId],
      )
    ).rows[0];

    // Cycle #3 inherits last valid commitment from cycle #1!
    const form3 = await (
      await request(ana, `${path}/cycles/${c3.id}/check-in`)
    ).json();
    const anchorForm3 = form3.goals.find(
      (g: { id: string }) => g.id === anaAnchorId,
    );
    expect(anchorForm3.previous_commitment).toMatchObject({
      cycle_number: 1,
      text: "Chegar a sessenta quilômetros acumulados no próximo ciclo.",
    });
  }, 25000);

  it("preserves wall-clock local hours across DST transitions when scheduling the next cycle", async () => {
    const ana = await login("dst");
    const created = await (
      await request(ana, "groups", "POST", {
        name: "DST Check",
        user_name: "Ana",
        timezone: "America/New_York",
        ends_at: "2027-12-31",
      })
    ).json();
    const groupId = created.group.id as string;

    // Activate group and seed cycle #1 on Fri 2027-03-05 18:00 EST (UTC-5 = 23:00Z)
    // Next cycle 14 days later is Fri 2027-03-19 18:00 EDT (UTC-4 = 22:00Z)
    await queryTestDatabase(
      `UPDATE groups SET status = 'active', started_at = '2027-03-01T15:00:00Z' WHERE id = $1`,
      [groupId],
    );
    await queryTestDatabase(
      `INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
       VALUES ($1, 1, '2027-03-05T23:00:00Z', '2027-03-08T05:00:00Z', '2027-03-09T05:00:00Z')`,
      [groupId],
    );

    const client = new Client(getTestEnvironment().database);
    await client.connect();
    let next;
    try {
      next = await scheduleNextCycle(client, groupId);
    } finally {
      await client.end();
    }
    expect(next).not.toBeNull();
    expect(next!.cycle_number).toBe(2);
    expect(next!.opens_at.toISOString()).toBe("2027-03-19T22:00:00.000Z");
    expect(next!.closes_at.toISOString()).toBe("2027-03-22T04:00:00.000Z");
    expect(next!.grace_ends_at.toISOString()).toBe("2027-03-23T04:00:00.000Z");
  });
});
