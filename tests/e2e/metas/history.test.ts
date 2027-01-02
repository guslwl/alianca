import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiRequest, createStartedGroup } from "@/tests/helpers/api";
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

describe("Histórico e navegação", () => {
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

  async function page(cookie: string, path: string) {
    const response = await fetch(server.baseUrl + path, {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    return response.text();
  }
  it("mostra só mudanças públicas, protege a janela e guarda o arquivamento", async () => {
    const { ana, bia, anaSecId, path, cycle1, biaAnchorId } =
      await createStartedGroup(server.baseUrl, {
        anaSecondary: {
          title: "Ler romances",
          measurement_type: "numeric",
          direction: "increase",
          unit: "livros",
          baseline_value: 0,
          target_value: 12,
        },
      });
    const goal = path + "/goals/" + anaSecId;
    const home = await fetch(server.baseUrl + "/", {
      redirect: "manual",
      headers: { cookie: ana },
    });
    expect(home.headers.get("location")).toContain("/mural");
    expect(
      (
        await req(ana, goal, "PATCH", {
          title: "Ler literatura",
          unit: "obras",
          why_context: "Explorar novos autores",
          why_is_public: true,
          private_notes: "Segredo reservado",
        })
      ).status,
    ).toBe(200);
    const html = await page(bia, "/grupo");
    expect(html).toContain("Explorar novos autores");
    expect(html).toContain("Ler romances");
    expect(html).not.toContain("Segredo reservado");
    expect(
      (await req(ana, goal, "PATCH", { why_is_public: false })).status,
    ).toBe(200);
    expect(await page(bia, "/grupo")).not.toContain("Explorar novos autores");
    await open(cycle1.id);
    expect((await req(ana, goal, "PATCH", { status: "archived" })).status).toBe(
      200,
    );
    expect(await page(bia, "/grupo")).not.toContain("Ler romances");
    expect(await page(bia, "/mural")).not.toContain("Ler literatura");
    expect(await page(ana, "/metas")).toContain("Meta arquivada");
    expect(
      (
        await req(bia, path + "/cycles/" + cycle1.id + "/check-in", "POST", {
          entries: [{ goal_id: biaAnchorId, status: "breather" }],
        })
      ).status,
    ).toBe(201);
    const unlocked = await page(bia, "/mural");
    expect(unlocked).toContain("arquivou a meta");
    expect(unlocked).toContain("Ler literatura");
    expect(unlocked).not.toContain("Segredo reservado");
    expect(unlocked).not.toContain("Explorar novos autores");
  });
});
