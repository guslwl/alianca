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

describe("Mural", () => {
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

  async function prepare() {
    const data = await createStartedGroup(server.baseUrl, {
      anaHope: "Nota reservada da Ana",
      anaSecondary: {
        title: "Leitura reservada",
        measurement_type: "numeric",
        direction: "increase",
        baseline_value: 0,
        target_value: 12,
        unit: "livros",
      },
    });
    const { ana, path, cycle1, anaAnchorId, anaSecId } = data;
    await open(cycle1.id);
    const cycle = path + "/cycles/" + cycle1.id;
    expect(
      (
        await req(ana, cycle + "/check-in", "POST", {
          entries: [
            {
              goal_id: anaAnchorId,
              status: "stuck",
              past_14_days: "Alguém pode correr comigo no sábado?",
              requested_help: true,
            },
            {
              goal_id: anaSecId,
              status: "on_track",
              reported_value: 3,
              past_14_days: "Terminei meu terceiro livro.",
              next_14_days: "Vou escolher outro livro.",
            },
          ],
        })
      ).status,
    ).toBe(201);
    const { check_in } = await (await req(ana, cycle + "/check-in")).json();
    const comments = path + "/check-ins/" + check_in.id + "/comments";
    expect(
      (await req(ana, comments, "POST", { body: "Comentário geral reservado" }))
        .status,
    ).toBe(201);
    return { ...data, cycle, comments, entryId: check_in.entries[0].id };
  }

  function page(cookie: string, query = "", rsc = false) {
    return fetch(server.baseUrl + "/mural" + query, {
      headers: { cookie, ...(rsc ? { RSC: "1" } : {}) },
      redirect: rsc ? "follow" : "manual",
    });
  }
  it("preserva a quinzena no login e respeita a associação ao grupo", async () => {
    const response = await page("", "?quinzena=1");
    expect(response.status).toBe(307);
    expect(
      new URL(
        response.headers.get("location")!,
        server.baseUrl,
      ).searchParams.get("redirect_to"),
    ).toBe("/mural?quinzena=1");
    const visitor = await loginUser(server.baseUrl, "visitante");
    expect(await (await page(visitor)).text()).toContain("Conclua sua entrada");
    const { ana } = await createStartedGroup(server.baseUrl);
    expect(await (await page(ana)).text()).toContain(
      "O primeiro check-in abre",
    );
    expect((await page(ana, "?quinzena=100")).status).toBe(404);
  });
  it("isola o pedido e suas respostas no HTML e RSC até o envio e mostra o histórico", async () => {
    const { bia, biaAnchorId, cycle, comments, entryId, cycle1 } =
      await prepare();
    expect(
      (
        await req(bia, comments, "POST", {
          body: "Eu corro com você",
          check_in_entry_id: entryId,
        })
      ).status,
    ).toBe(201);
    for (const rsc of [false, true]) {
      const response = await page(bia, "?quinzena=1", rsc);
      expect(response.headers.get("content-type")).toContain(
        rsc ? "text/x-component" : "text/html",
      );
      const html = await response.text();
      expect(html).toContain("Fazer meu check-in");
      expect(html).toContain("correr comigo no sábado");
      expect(html).toContain("Eu corro com você");
      expect(html).not.toContain("Comentário geral reservado");
      expect(html).not.toContain("Leitura reservada");
      expect(html).not.toContain("terceiro livro");
      expect(html).not.toContain("Nota reservada da Ana");
    }
    await queryTestDatabase(
      "UPDATE check_in_cycles SET closes_at=now()-interval '1 minute' WHERE id=$1",
      [cycle1.id],
    );
    expect(
      (
        await req(bia, cycle + "/check-in", "POST", {
          entries: [{ goal_id: biaAnchorId, status: "breather" }],
        })
      ).status,
    ).toBe(201);
    const full = await (await page(bia)).text();
    expect(full).toContain("Enviado na prorrogação");
    expect(full).toContain("Editar meu check-in");
    expect(full).toContain("Comentário geral reservado");
    expect(full).toContain("terceiro livro");
    expect(full).not.toContain("Nota reservada da Ana");
    expect(full).not.toContain("Treinar terça e quinta cedo");
    await queryTestDatabase(
      "UPDATE check_in_cycles SET grace_ends_at=now()-interval '1 second' WHERE id=$1",
      [cycle1.id],
    );
    expect(await (await page(bia, "?historico=1")).text()).toContain(
      "/mural?quinzena=1",
    );
    const closed = await (await page(bia, "?quinzena=1")).text();
    expect(closed).toContain("participaram");
    expect(closed).not.toContain("Editar meu check-in");
  });
});
