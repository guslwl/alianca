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

  it("seals letters until ends_at, gates hope_note behind explicit reveal, blocks post-end edits, and preserves former-member letter access", async () => {
    const { ana, bia, group, groupId, path, inviteCode } =
      await createStartedGroup(server.baseUrl, {
        groupName: "Cápsula 2027",
        anaLetter: "Carta lacrada da Ana para abrir só no final do ciclo.",
        anaHope: "Lembre por que você começou, Ana.",
        biaLetter: "Carta lacrada da Bia que permanece dela mesmo se sair.",
        biaHope: "Respira fundo e dê o próximo passo, Bia.",
      });

    // Preparing member cannot access capsule before sealing
    const prep = await loginUser(server.baseUrl, "prep");
    await req(prep, `invites/${inviteCode}`, "POST");
    expect((await req(prep, `${path}/capsule`)).status).toBe(403);
    expect(
      (
        await req(prep, `${path}/capsule`, "PATCH", {
          hope_note: "Ainda em preparação",
        })
      ).status,
    ).toBe(403);

    // Outsider cannot read or edit
    const outsider = await loginUser(server.baseUrl, "outsider");
    expect((await req(outsider, `${path}/capsule`)).status).toBe(403);
    expect(
      (
        await req(outsider, `${path}/capsule`, "PATCH", {
          hope_note: "Invasão",
        })
      ).status,
    ).toBe(403);

    // Default GET hides both letter_content and hope_note text
    const sealed = await (await req(ana, `${path}/capsule`)).json();
    expect(sealed.capsule).toEqual({
      group_id: groupId,
      ends_at: group.ends_at,
      letter_sealed_at: expect.any(String),
      letter_unlocked: false,
      letter_content: null,
      has_hope_note: true,
    });
    expect("hope_note" in sealed.capsule).toBe(false);

    // Explicit reveal returns hope_note while keeping letter_content locked
    const revealed = await (
      await req(ana, `${path}/capsule?reveal_hope_note=true`)
    ).json();
    expect(revealed.capsule.letter_unlocked).toBe(false);
    expect(revealed.capsule.letter_content).toBeNull();
    expect(revealed.capsule.hope_note).toBe(
      "Lembre por que você começou, Ana.",
    );

    // PATCH cannot mutate letter_content
    expect(
      (
        await req(ana, `${path}/capsule`, "PATCH", {
          hope_note: "Atualizada",
          letter_content: "Tentativa de adulterar carta",
        })
      ).status,
    ).toBe(400);

    // PATCH updates and clears hope_note
    const updated = await req(ana, `${path}/capsule`, "PATCH", {
      hope_note: "Um passo pequeno já mantém a chama acesa.",
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({
      has_hope_note: true,
      hope_note: "Um passo pequeno já mantém a chama acesa.",
    });

    const cleared = await req(ana, `${path}/capsule`, "PATCH", {
      hope_note: null,
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({
      has_hope_note: false,
      hope_note: null,
    });

    // Bia leaves the group cleanly; before ends_at, even ?reveal_hope_note=true does not expose hope_note
    expect((await req(bia, `${path}/membership`, "DELETE")).status).toBe(200);
    expect(
      (
        await req(bia, `${path}/capsule`, "PATCH", {
          hope_note: "Não pode editar após sair",
        })
      ).status,
    ).toBe(403);
    const biaBeforeEnd = await (
      await req(bia, `${path}/capsule?reveal_hope_note=true`)
    ).json();
    expect(biaBeforeEnd.capsule.letter_unlocked).toBe(false);
    expect(biaBeforeEnd.capsule.letter_content).toBeNull();
    expect("hope_note" in biaBeforeEnd.capsule).toBe(false);

    // Advance past ends_at: active edits rejected with 409, letters unlock for both active & former members
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 minute' WHERE id = $1",
      [groupId],
    );

    expect(
      (
        await req(ana, `${path}/capsule`, "PATCH", {
          hope_note: "Após encerramento",
        })
      ).status,
    ).toBe(409);

    const anaUnlocked = await (await req(ana, `${path}/capsule`)).json();
    expect(anaUnlocked.capsule.letter_unlocked).toBe(true);
    expect(anaUnlocked.capsule.letter_content).toBe(
      "Carta lacrada da Ana para abrir só no final do ciclo.",
    );

    const biaUnlocked = await (await req(bia, `${path}/capsule`)).json();
    expect(biaUnlocked.capsule.letter_unlocked).toBe(true);
    expect(biaUnlocked.capsule.letter_content).toBe(
      "Carta lacrada da Bia que permanece dela mesmo se sair.",
    );
    expect(biaUnlocked.capsule.hope_note).toBe(
      "Respira fundo e dê o próximo passo, Bia.",
    );

    // Outsider still gets 403 even after ends_at
    expect((await req(outsider, `${path}/capsule`)).status).toBe(403);
  }, 20000);
});
