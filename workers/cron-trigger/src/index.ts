interface Env {
  APP_URL: string;
  CRON_SECRET: string;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

interface TickSummary {
  outbox?: {
    failed?: number;
  };
}

function resolveTickUrl(rawAppUrl: string | undefined): string {
  const trimmed = rawAppUrl?.trim();
  if (!trimmed) {
    throw new Error("Missing APP_URL configuration for cron trigger.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid APP_URL configuration for cron trigger.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("APP_URL must use https protocol.");
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      "APP_URL must be an origin URL without credentials, path, query string, or fragment.",
    );
  }

  return `${parsed.origin}/api/v1/cron/tick`;
}

const worker = {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const tickUrl = resolveTickUrl(env.APP_URL);
    const secret = env.CRON_SECRET?.trim();
    if (!secret) {
      throw new Error("Missing CRON_SECRET configuration for cron trigger.");
    }

    const response = await fetch(tickUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error(
        `Cron tick request was redirected (HTTP ${response.status}).`,
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Cron tick request failed with HTTP ${response.status}.`);
    }

    const summary = (await response
      .json()
      .catch(() => null)) as TickSummary | null;
    if (
      summary?.outbox &&
      typeof summary.outbox.failed === "number" &&
      summary.outbox.failed > 0
    ) {
      console.warn("Cron tick reported failed outbox deliveries.", {
        failed: summary.outbox.failed,
      });
    }
  },
};

export default worker;
