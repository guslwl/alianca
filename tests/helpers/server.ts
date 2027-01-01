import { getTestEnvironment } from "@/tests/helpers/environment";

const STARTUP_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 200;
export const TEST_SERVER_HOOK_TIMEOUT_MS = STARTUP_TIMEOUT_MS + 5_000;

export interface TestServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

async function waitForExternalServer(baseUrl: string): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(baseUrl);
      await response.body?.cancel();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  throw new Error(`Timed out waiting for Next.js server at ${baseUrl}.`);
}

export async function startTestServer(
  profile: "default" | "withoutMigrationSecret" = "default",
): Promise<TestServer> {
  const { baseUrl } = getTestEnvironment(
    profile === "withoutMigrationSecret"
      ? {
          ...process.env,
          TEST_BASE_URL: process.env.TEST_UNCONFIGURED_URL,
        }
      : process.env,
  );
  await waitForExternalServer(baseUrl);
  // The test runner owns the shared Next.js process.
  return { baseUrl, stop: async () => {} };
}
