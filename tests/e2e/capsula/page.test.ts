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

describe("Cápsula do tempo", () => {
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

  function page(cookie: string, query = "", rsc = false) {
    return fetch(server.baseUrl + "/capsula" + query, {
      headers: { cookie, ...(rsc ? { RSC: "1" } : {}) },
      redirect: rsc ? "follow" : "manual",
    });
  }

  it("preserva o destino no login e restringe o histórico ao autor", async () => {
    const { groupId } = await createStartedGroup(server.baseUrl);
    const query = "?grupo=" + groupId;
    const response = await page("", query);
    expect(response.status).toBe(307);
    expect(
      new URL(
        response.headers.get("location")!,
        server.baseUrl,
      ).searchParams.get("redirect_to"),
    ).toBe("/capsula" + query);
    const visitor = await loginUser(server.baseUrl, "visitante");
    expect(await (await page(visitor)).text()).toContain(
      "Você ainda não lacrou",
    );
    expect((await page(visitor, query)).status).toBe(404);
  });

  it("omite textos lacrados do HTML e do RSC e abre apenas a própria carta, mesmo após sair", async () => {
    const { ana, bia, path, groupId } = await createStartedGroup(
      server.baseUrl,
      {
        anaLetter: "Uma carta confidencial escrita pela Ana para o futuro.",
        anaHope: "Recado secreto de Ana",
        biaLetter: "Uma carta confidencial escrita pela Bia para o futuro.",
        biaHope: "Recado secreto de Bia",
      },
    );
    for (const rsc of [false, true]) {
      const response = await page(ana, "?reveal_hope_note=true", rsc);
      expect(response.headers.get("content-type")).toContain(
        rsc ? "text/x-component" : "text/html",
      );
      const sealed = await response.text();
      expect(sealed).toContain("Carta lacrada");
      expect(sealed).not.toContain("carta confidencial");
      expect(sealed).not.toContain("Recado secreto");
    }
    expect(await (await page(ana)).text()).toContain("Revelar para editar");
    expect((await req(bia, path + "/membership", "DELETE")).status).toBe(200);
    const former = await (await page(bia)).text();
    expect(former).toContain("Carta lacrada");
    expect(former).not.toContain("Revelar para editar");
    await queryTestDatabase(
      "UPDATE groups SET ends_at = now() - interval '1 minute' WHERE id = $1",
      [groupId],
    );
    for (const [cookie, author, other] of [
      [ana, "Ana", "Bia"],
      [bia, "Bia", "Ana"],
    ]) {
      const opened = await (await page(cookie, "?grupo=" + groupId)).text();
      expect(opened).toContain("escrita pela " + author);
      expect(opened).toContain("Recado secreto de " + author);
      expect(opened).not.toContain("escrita pela " + other);
      expect(opened).not.toContain("Recado secreto de " + other);
      expect(opened).not.toContain("Revelar para editar");
    }
  });
});
