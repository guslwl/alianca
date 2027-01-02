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

describe("Check-in quinzenal", () => {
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

  async function open(id: string) {
    await queryTestDatabase(
      `UPDATE check_in_cycles SET opens_at=now()-interval '1 hour', closes_at=now()+interval '1 day',grace_ends_at=now()+interval '2 days' WHERE id=$1`,
      [id],
    );
  }

  async function page(cookie: string) {
    const response = await fetch(server.baseUrl + "/check-in", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(response.status).toBe(200);
    return response.text();
  }
  it("exige login e orienta quem ainda não entrou no grupo", async () => {
    const response = await fetch(server.baseUrl + "/check-in", {
      redirect: "manual",
    });
    expect(response.status).toBe(307);
    expect(
      new URL(
        response.headers.get("location")!,
        server.baseUrl,
      ).searchParams.get("redirect_to"),
    ).toBe("/check-in");
    expect(await page(await loginUser(server.baseUrl, "visitante"))).toContain(
      "Conclua sua entrada",
    );
  });
  it("separa as respostas por pessoa, oculta a nota e respeita a janela de edição", async () => {
    const { ana, bia, cycle1, path, anaAnchorId } = await createStartedGroup(
      server.baseUrl,
      { anaHope: "Esperança privada da Ana" },
    );
    expect(await page(ana)).toContain("O próximo check-in abre");
    await open(cycle1.id);
    const html = await page(ana);
    expect(html).toContain("Correr 300 km");
    expect(html).toContain("Travado");
    expect(html).not.toContain("Esperança privada da Ana");
    expect(html).not.toContain("Treinar terça e quinta cedo");
    const route = path + "/cycles/" + cycle1.id + "/check-in";
    const entry = {
      goal_id: anaAnchorId,
      status: "stuck",
      past_14_days: "Senti uma dor no joelho ontem.",
    };
    expect((await req(ana, route, "POST", { entries: [entry] })).status).toBe(
      201,
    );
    const sent = await page(ana);
    expect(sent).toContain("Editar check-in");
    expect(sent).toContain(entry.past_14_days);
    expect(sent).not.toContain("Esperança privada da Ana");
    expect(await page(bia)).not.toContain(entry.past_14_days);
    await queryTestDatabase(
      "UPDATE check_in_cycles SET closes_at=now()-interval '1 minute' WHERE id=$1",
      [cycle1.id],
    );
    expect(
      (
        await req(ana, route, "PATCH", {
          entries: [{ goal_id: anaAnchorId, status: "breather" }],
        })
      ).status,
    ).toBe(200);
    const grace = await page(ana);
    expect(grace).toContain("Prorrogação até");
    expect(grace).toContain("Editado em");
    expect(grace).toContain("Respiro");
    await queryTestDatabase(
      "UPDATE check_in_cycles SET grace_ends_at=now()-interval '1 second' WHERE id=$1",
      [cycle1.id],
    );
    const closed = await page(ana);
    expect(closed).toContain("Encerrada");
    expect(closed).not.toContain("Editar check-in");
  });
});
