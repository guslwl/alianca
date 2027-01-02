import { describe, expect, it } from "vitest";
import worker from "@/workers/cron-trigger/src/index";

const controller = { cron: "0 * * * *", scheduledTime: 0 };

describe("cron-trigger worker config validation", () => {
  it("rejects missing, blank, or invalid APP_URL values", async () => {
    for (const appUrl of ["", "   ", "not-a-url"]) {
      await expect(
        worker.scheduled(controller, {
          APP_URL: appUrl,
          CRON_SECRET: "secret",
        }),
      ).rejects.toThrow(/APP_URL/);
    }
  });

  it("rejects cleartext http APP_URL", async () => {
    await expect(
      worker.scheduled(controller, {
        APP_URL: "http://alianca.example",
        CRON_SECRET: "secret",
      }),
    ).rejects.toThrow(/https/);
  });

  it("rejects APP_URL with credentials, path, query string, or fragment", async () => {
    for (const appUrl of [
      "https://user:pass@alianca.example",
      "https://alianca.example/subpath",
      "https://alianca.example/?foo=bar",
      "https://alianca.example/#section",
    ]) {
      await expect(
        worker.scheduled(controller, {
          APP_URL: appUrl,
          CRON_SECRET: "secret",
        }),
      ).rejects.toThrow(/origin URL/);
    }
  });

  it("rejects missing or blank CRON_SECRET", async () => {
    for (const secret of ["", "   "]) {
      await expect(
        worker.scheduled(controller, {
          APP_URL: "https://alianca.example",
          CRON_SECRET: secret,
        }),
      ).rejects.toThrow(/CRON_SECRET/);
    }
  });
});
