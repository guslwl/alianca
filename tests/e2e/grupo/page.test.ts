import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiRequest, loginUser } from "@/tests/helpers/api";
import { queryTestDatabase } from "@/tests/helpers/database";
import { clearMailbox } from "@/tests/helpers/email";
import { migrateTestDatabase } from "@/tests/helpers/migrations";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

describe("Entrada e grupo", () => {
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
    const response = await fetch(server.baseUrl + "/grupo" + query, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(response.status).toBe(200);
    return response.text();
  }
  it("preserva o convite no login e rejeita convites inválidos sem entrar", async () => {
    const dest = "/grupo?convite=" + "a".repeat(43);
    const response = await fetch(server.baseUrl + dest, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(
      new URL(
        response.headers.get("location")!,
        server.baseUrl,
      ).searchParams.get("redirect_to"),
    ).toBe(dest);
    const user = await loginUser(server.baseUrl, "visitante");
    expect(await page(user, "?convite=inválido")).toContain(
      "Convite indisponível",
    );
    expect(await page(user)).toContain("Sua primeira aliança");
    expect(await page(user, "?novo=1")).toContain("Nome do grupo");
  });
  it("prepara dois integrantes, limita os controles do responsável e preserva os dados privados", async () => {
    const { baseUrl } = server;
    const ana = await loginUser(baseUrl, "ana");
    const bia = await loginUser(baseUrl, "bia");
    const created = await (
      await apiRequest(baseUrl, ana, "groups", "POST", {
        user_name: "Ana",
        name: "Leituras da Serra",
      })
    ).json();
    const path = "groups/" + created.group.id;
    const invitation = "?convite=" + created.invite_code;
    const prep = await page(ana);
    expect(prep).toContain("Aceito o Termo");
    expect(prep).toContain("Definir meta âncora");
    expect(prep).not.toContain("Iniciar Aliança");
    const preview = await page(bia, invitation);
    expect(preview).toContain("Leituras da Serra");
    expect(preview).toContain("Entrar no grupo");
    expect(await page(bia)).toContain("Sua primeira aliança");
    expect(
      (await apiRequest(baseUrl, bia, "invites/" + created.invite_code, "POST"))
        .status,
    ).toBe(201);
    async function prepare(cookie: string, name: string) {
      const { membership } = await (
        await apiRequest(baseUrl, cookie, path + "/onboarding")
      ).json();
      const result = await apiRequest(
        baseUrl,
        cookie,
        path + "/onboarding",
        "POST",
        {
          membership_id: membership.id,
          name,
          terms_accepted: true,
          anchor_goal: {
            title: "Livros de " + name,
            measurement_type: "milestones",
            milestones: ["Romance", "Poesia"],
            private_notes: "Lembrete secreto",
          },
          letter_content: "Minha carta confidencial de dezembro",
          hope_note: "Respire fundo",
        },
      );
      expect(result.status).toBe(200);
    }
    await prepare(ana, "Ana");
    const draft = await page(ana);
    expect(draft).toContain("Link de convite");
    expect(draft).not.toContain(created.invite_code);
    expect(draft).not.toContain("Iniciar Aliança");
    await prepare(bia, "Bia");
    expect(await page(ana)).toContain("Iniciar Aliança");
    const member = await page(bia);
    expect(member).not.toContain("Iniciar Aliança");
    expect(member).not.toContain("Link de convite");
    expect(member).not.toContain("Cancelar grupo");
    expect(
      (await apiRequest(baseUrl, ana, path + "/start", "POST")).status,
    ).toBe(200);
    const active = await page(bia);
    expect(active).toContain("Livros de Ana");
    expect(active).toContain('aria-label="Principal"');
    for (const slug of ["metas", "mural", "grupo", "capsula"]) {
      expect(active).toContain(`href="/${slug}"`);
    }
    expect(active).not.toContain("Minha carta confidencial");
    expect(active).not.toContain("Respire fundo");
    expect(active).not.toContain("Lembrete secreto");
    expect(
      (await apiRequest(baseUrl, bia, path + "/membership", "DELETE")).status,
    ).toBe(200);
    expect(await page(bia)).toContain("Sua primeira aliança");
    expect(await page(ana)).not.toContain("Livros de Bia");
  });
});
