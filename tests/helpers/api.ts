import { expect } from "vitest";
import { confirmToken, requestToken } from "@/tests/helpers/auth";

export async function loginUser(baseUrl: string, name: string) {
  const session = await confirmToken(
    baseUrl,
    await requestToken(baseUrl, `${name}@example.com`),
  );
  if (session.status !== 201) throw new Error("Login failed");
  await session.body?.cancel();
  return session.headers.get("set-cookie")!.split(";")[0];
}

export function apiRequest(
  baseUrl: string,
  cookie: string,
  path: string,
  method = "GET",
  body?: unknown,
) {
  return fetch(`${baseUrl}/api/v1/${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      Origin: baseUrl,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export async function createStartedGroup(
  baseUrl: string,
  options: {
    groupName?: string;
    anaAnchor?: Record<string, unknown>;
    biaAnchor?: Record<string, unknown>;
    anaSecondary?: Record<string, unknown>;
    anaLetter?: string;
    anaHope?: string;
    biaLetter?: string;
    biaHope?: string;
  } = {},
) {
  const ana = await loginUser(baseUrl, "ana");
  const bia = await loginUser(baseUrl, "bia");

  const created = await (
    await apiRequest(baseUrl, ana, "groups", "POST", {
      name: options.groupName ?? "Mesa de Foco",
      user_name: "Ana",
    })
  ).json();

  const groupId = created.group.id as string;
  const path = `groups/${groupId}`;

  await apiRequest(baseUrl, bia, `invites/${created.invite_code}`, "POST");

  const anaForm = await (
    await apiRequest(baseUrl, ana, `${path}/onboarding`)
  ).json();
  const anaOnboard = await (
    await apiRequest(baseUrl, ana, `${path}/onboarding`, "POST", {
      membership_id: anaForm.membership.id,
      terms_accepted: true,
      anchor_goal: options.anaAnchor ?? {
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
      letter_content:
        options.anaLetter ??
        "Quero chegar em dezembro com constância na corrida.",
      ...(options.anaHope !== undefined
        ? { hope_note: options.anaHope }
        : { hope_note: "Basta calçar o tênis." }),
    })
  ).json();

  const biaForm = await (
    await apiRequest(baseUrl, bia, `${path}/onboarding`)
  ).json();
  const biaOnboard = await (
    await apiRequest(baseUrl, bia, `${path}/onboarding`, "POST", {
      membership_id: biaForm.membership.id,
      name: "Bia",
      terms_accepted: true,
      anchor_goal: options.biaAnchor ?? {
        title: "Lançar aplicativo pessoal",
        measurement_type: "milestones",
        milestones: ["Protótipo", "Beta", "Lançamento"],
        why_context: "Quero compartilhar com amigos",
        why_is_public: true,
        private_notes: "Notas confidenciais da Bia",
      },
      letter_content:
        options.biaLetter ?? "Quero olhar para trás e ver o app publicado.",
      ...(options.biaHope !== undefined ? { hope_note: options.biaHope } : {}),
    })
  ).json();

  let anaSecId: string | null = null;
  if (options.anaSecondary) {
    const sec = await (
      await apiRequest(
        baseUrl,
        ana,
        `${path}/goals`,
        "POST",
        options.anaSecondary,
      )
    ).json();
    anaSecId = sec.goal.id as string;
  }

  expect((await apiRequest(baseUrl, ana, `${path}/start`, "POST")).status).toBe(
    200,
  );

  const cyclesBody = await (
    await apiRequest(baseUrl, ana, `${path}/cycles`)
  ).json();

  return {
    ana,
    bia,
    group: created.group,
    groupId,
    path,
    inviteCode: created.invite_code as string,
    cycle1: cyclesBody.cycles[0],
    anaMemberId: anaOnboard.membership.id as string,
    biaMemberId: biaOnboard.membership.id as string,
    anaAnchorId: anaOnboard.anchor_goal_id as string,
    anaSecId,
    biaAnchorId: biaOnboard.anchor_goal_id as string,
  };
}
