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

describe("GET /metas", () => {
  let server: TestServer;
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

  async function page(cookie: string, query = "") {
    const response = await fetch(server.baseUrl + "/metas" + query, {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(response.url).toContain("/metas");
    return response.text();
  }

  it("preserves the destination for anonymous users and handles missing membership", async () => {
    const response = await fetch(server.baseUrl + "/metas", {
      redirect: "manual",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain(
      "/login?redirect_to=/metas",
    );
    const html = await page(await loginUser(server.baseUrl, "visitante"));
    expect(html).toContain("Você ainda não participa de um grupo");
    expect(html).not.toContain("Criar meta");
  });

  it("renders only the signed-in member's goals, including private fields and step progress", async () => {
    const { ana, bia, path, anaAnchorId } = await createStartedGroup(
      server.baseUrl,
      {
        anaSecondary: {
          title: "Reduzir tempo de tela",
          measurement_type: "numeric",
          direction: "decrease",
          baseline_value: 4,
          target_value: 2,
          unit: "h",
        },
      },
    );
    const html = await page(ana);
    expect(html).toContain("Mesa de Foco");
    expect(html).toContain("Correr 300 km no ano");
    expect(html).toContain("4 h para 2 h");
    expect(html).toContain("Arquivar meta");
    expect(html).not.toContain("Tornar meta âncora");
    expect(html).toContain("Motivo secreto da Ana");
    expect(html).not.toContain("Notas confidenciais da Bia");
    expect(html).not.toContain("Lançar aplicativo pessoal");
    expect(html).not.toContain("Basta calçar o tênis.");
    const other = await page(bia);
    expect(other).toContain("0 de 3 etapas");
    expect(other).toContain("Protótipo");
    expect(other).not.toContain("Arquivar meta");
    expect(other).not.toContain("Motivo secreto da Ana");
    const result = await apiRequest(
      server.baseUrl,
      ana,
      path + "/goals/" + anaAnchorId,
      "PATCH",
      { private_notes: "Revisar plano toda sexta" },
    );
    expect(result.status).toBe(200);
    expect(await page(ana)).toContain("Revisar plano toda sexta");
    expect(await page(bia)).not.toContain("Revisar plano toda sexta");
    expect(await page(ana, "?nova=1")).toContain("Criar meta");
    for (let i = 0; i < 3; i++) {
      const created = await apiRequest(
        server.baseUrl,
        ana,
        path + "/goals",
        "POST",
        {
          title: "Projeto " + i,
          measurement_type: "milestones",
          milestones: ["Rascunho", "Revisão"],
        },
      );
      expect(created.status).toBe(201);
    }
    const full = await page(ana, "?nova=1");
    expect(full).toContain("cinco metas ativas");
    expect(full).not.toContain("Criar meta");
    const completed = await apiRequest(
      server.baseUrl,
      ana,
      path + "/goals/" + anaAnchorId,
      "PATCH",
      { status: "completed" },
    );
    expect(completed.status).toBe(200);
    expect(await page(ana)).toContain("Tornar meta âncora");
  });
});
