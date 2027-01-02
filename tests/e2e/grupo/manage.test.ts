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

describe("Gestão da conta e de vagas", () => {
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

  async function group(cookie: string) {
    const res = await fetch(server.baseUrl + "/grupo", { headers: { cookie } });
    expect(res.status).toBe(200);
    return res.text();
  }
  it("mantém um único pedido por conta, permite cancelar e não remove a sessão", async () => {
    const route = "user/deletion-request";
    expect((await req("", route, "POST")).status).toBe(401);
    const ana = await loginUser(server.baseUrl, "ana");
    const bia = await loginUser(server.baseUrl, "bia");
    for (let i = 0; i < 2; i++)
      expect((await req(ana, route, "POST")).status).toBe(200);
    expect(
      (await queryTestDatabase("SELECT user_id FROM deletion_requests"))
        .rowCount,
    ).toBe(1);
    expect(await group(bia)).not.toContain("Exclusão solicitada");
    await req(bia, route, "DELETE");
    expect(await group(ana)).toContain("Exclusão solicitada");
    expect((await req(ana, route, "DELETE")).status).toBe(200);
    expect(await group(ana)).toContain("Solicitar exclusão da conta");
  });
  it("restringe o arquivamento ao responsável após duas faltas, troca o convite e preserva a carta", async () => {
    const { ana, bia, path, anaMemberId, biaMemberId, groupId, inviteCode } =
      await createStartedGroup(server.baseUrl);
    const route = path + "/members/" + biaMemberId;
    expect(
      (await req(bia, path + "/members/" + anaMemberId, "DELETE")).status,
    ).toBe(403);
    expect((await req(ana, route, "DELETE")).status).toBe(409);
    expect(await group(ana)).not.toContain("Arquivar integrante");
    await queryTestDatabase(
      `UPDATE check_in_cycles SET opens_at=now()-interval '21 days',closes_at=now()-interval '19 days',grace_ends_at=now()-interval '18 days' WHERE group_id=$1`,
      [groupId],
    );
    expect((await req(ana, route, "DELETE")).status).toBe(409);
    await queryTestDatabase(
      `INSERT INTO check_in_cycles(group_id,cycle_number,opens_at,closes_at,grace_ends_at)
 VALUES($1,2,now()-interval '7 days',now()-interval '5 days',now()-interval '4 days')`,
      [groupId],
    );
    expect(await group(ana)).toContain("Arquivar integrante");
    expect(await group(bia)).not.toContain("Arquivar integrante");
    expect(
      (await req(ana, path + "/members/" + anaMemberId, "DELETE")).status,
    ).toBe(409);
    expect((await req(ana, route, "DELETE")).status).toBe(200);
    expect((await req(ana, route, "DELETE")).status).toBe(409);
    expect((await req(bia, path, "GET")).status).toBe(403);
    expect((await req(bia, "invites/" + inviteCode, "POST")).status).toBe(404);
    expect(
      (await (await req(bia, path + "/capsule")).json()).capsule.letter_content,
    ).toBeNull();
    await queryTestDatabase(
      "UPDATE groups SET ends_at=now()-interval '1 minute' WHERE id=$1",
      [groupId],
    );
    expect(
      (await (await req(bia, path + "/capsule")).json()).capsule.letter_content,
    ).toContain("app publicado");
  });
  it("só permite liberar manualmente uma vaga em preparação depois de sete dias", async () => {
    const { ana, inviteCode, path } = await createStartedGroup(server.baseUrl);
    const caio = await loginUser(server.baseUrl, "caio");
    const { membership } = await (
      await req(caio, "invites/" + inviteCode, "POST")
    ).json();
    const route = path + "/members/" + membership.id;
    expect((await req(ana, route, "DELETE")).status).toBe(409);
    await queryTestDatabase(
      "UPDATE group_members SET joined_at=now()-interval '8 days' WHERE id=$1",
      [membership.id],
    );
    expect(await group(ana)).toContain("Preparação pendente");
    expect((await req(ana, route, "DELETE")).status).toBe(200);
  });
});
