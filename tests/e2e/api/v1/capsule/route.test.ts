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

describe("Time Capsule APIs", () => {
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

  it("seals letters until ends_at, gates hope_note behind explicit reveal, and preserves former-member letter access", async () => {
    const ana = await login("ana");
    const bia = await login("bia");
    const outsider = await login("outsider");

    const created = await (
      await request(ana, "groups", "POST", {
        name: "Cápsula 2027",
        user_name: "Ana",
      })
    ).json();
    const groupId = created.group.id as string;
    const path = `groups/${groupId}`;

    await request(bia, `invites/${created.invite_code}`, "POST");

    // Preparing members cannot access capsule before sealing
    expect((await request(ana, `${path}/capsule`)).status).toBe(403);
    expect(
      (
        await request(ana, `${path}/capsule`, "PATCH", {
          hope_note: "Ainda em preparação",
        })
      ).status,
    ).toBe(403);

    const onboard = async (
      cookie: string,
      name: string,
      letter: string,
      hope: string,
    ) => {
      const form = await (await request(cookie, `${path}/onboarding`)).json();
      expect(
        (
          await request(cookie, `${path}/onboarding`, "POST", {
            membership_id: form.membership.id,
            name,
            terms_accepted: true,
            anchor_goal: {
              title: `Meta de ${name}`,
              measurement_type: "numeric",
              direction: "increase",
              baseline_value: 0,
              target_value: 10,
              unit: "itens",
            },
            letter_content: letter,
            hope_note: hope,
          })
        ).status,
      ).toBe(200);
    };

    await onboard(
      ana,
      "Ana",
      "Carta lacrada da Ana para abrir só no final do ciclo.",
      "Lembre por que você começou, Ana.",
    );
    await onboard(
      bia,
      "Bia",
      "Carta lacrada da Bia que permanece dela mesmo se sair.",
      "Respira fundo e dê o próximo passo, Bia.",
    );
    expect((await request(ana, `${path}/start`, "POST")).status).toBe(200);

    // Outsider cannot read or edit
    expect((await request(outsider, `${path}/capsule`)).status).toBe(403);
    expect(
      (
        await request(outsider, `${path}/capsule`, "PATCH", {
          hope_note: "Invasão",
        })
      ).status,
    ).toBe(403);

    // Default GET hides both letter_content and hope_note text
    const sealed = await (await request(ana, `${path}/capsule`)).json();
    expect(sealed.capsule).toEqual({
      group_id: groupId,
      ends_at: created.group.ends_at,
      letter_sealed_at: expect.any(String),
      letter_unlocked: false,
      letter_content: null,
      has_hope_note: true,
    });
    expect("hope_note" in sealed.capsule).toBe(false);

    // Explicit reveal returns hope_note while keeping letter_content locked
    const revealed = await (
      await request(ana, `${path}/capsule?reveal_hope_note=true`)
    ).json();
    expect(revealed.capsule.letter_unlocked).toBe(false);
    expect(revealed.capsule.letter_content).toBeNull();
    expect(revealed.capsule.hope_note).toBe(
      "Lembre por que você começou, Ana.",
    );

    // PATCH cannot mutate letter_content
    expect(
      (
        await request(ana, `${path}/capsule`, "PATCH", {
          hope_note: "Atualizada",
          letter_content: "Tentativa de adulterar carta",
        })
      ).status,
    ).toBe(400);

    // PATCH updates and clears hope_note
    const updated = await request(ana, `${path}/capsule`, "PATCH", {
      hope_note: "Um passo pequeno já mantém a chama acesa.",
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({
      has_hope_note: true,
      hope_note: "Um passo pequeno já mantém a chama acesa.",
    });

    const cleared = await request(ana, `${path}/capsule`, "PATCH", {
      hope_note: null,
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({
      has_hope_note: false,
      hope_note: null,
    });

    // Bia leaves the group cleanly; her letter remains sealed until ends_at
    expect((await request(bia, `${path}/membership`, "DELETE")).status).toBe(
      200,
    );
    expect(
      (
        await request(bia, `${path}/capsule`, "PATCH", {
          hope_note: "Não pode editar após sair",
        })
      ).status,
    ).toBe(403);
    const biaBeforeEnd = await (await request(bia, `${path}/capsule`)).json();
    expect(biaBeforeEnd.capsule.letter_unlocked).toBe(false);
    expect(biaBeforeEnd.capsule.letter_content).toBeNull();

    // Advance past ends_at: both Ana (active) and Bia (left) unlock their own letters
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 minute' WHERE id = $1",
      [groupId],
    );

    const anaUnlocked = await (await request(ana, `${path}/capsule`)).json();
    expect(anaUnlocked.capsule.letter_unlocked).toBe(true);
    expect(anaUnlocked.capsule.letter_content).toBe(
      "Carta lacrada da Ana para abrir só no final do ciclo.",
    );

    const biaUnlocked = await (await request(bia, `${path}/capsule`)).json();
    expect(biaUnlocked.capsule.letter_unlocked).toBe(true);
    expect(biaUnlocked.capsule.letter_content).toBe(
      "Carta lacrada da Bia que permanece dela mesmo se sair.",
    );
    expect(biaUnlocked.capsule.hope_note).toBe(
      "Respira fundo e dê o próximo passo, Bia.",
    );

    // Outsider still gets 403 even after ends_at
    expect((await request(outsider, `${path}/capsule`)).status).toBe(403);
  }, 20000);
});
