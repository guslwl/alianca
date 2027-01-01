import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseEnv } from "node:util";

const HOST = "127.0.0.1";
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 200;

export const TEST_SERVER_HOOK_TIMEOUT_MS = STARTUP_TIMEOUT_MS + 5_000;

export interface TestServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

function loadDevelopmentEnv(): Record<string, string> {
  const envFilePath = path.resolve(process.cwd(), ".env.development");
  if (!fs.existsSync(envFilePath)) {
    return {};
  }

  const parsed = parseEnv(fs.readFileSync(envFilePath, "utf8"));
  const envVars: Record<string, string> = {};

  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string") {
      envVars[key] = value;
    }
  }

  return envVars;
}

function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => {
          reject(new Error("Could not determine an available port."));
        });
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to signaling the direct child if process-group signaling fails.
    }
  }

  child.kill(signal);
}

function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const forceKillTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        killProcessTree(child, "SIGKILL");
      }
    }, SHUTDOWN_TIMEOUT_MS);

    child.once("exit", () => {
      clearTimeout(forceKillTimer);
      resolve();
    });

    killProcessTree(child, "SIGTERM");
  });
}

async function waitForServer(
  baseUrl: string,
  child: ChildProcess,
  getLogs: () => string,
): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Next.js server exited prematurely (code=${child.exitCode}, signal=${child.signalCode}).\n${getLogs()}`,
      );
    }

    try {
      const response = await fetch(baseUrl);
      await response.body?.cancel();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  throw new Error(
    `Timed out waiting for Next.js server at ${baseUrl}.\n${getLogs()}`,
  );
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

export async function startTestServer(): Promise<TestServer> {
  const externalBaseUrl = process.env.TEST_BASE_URL?.trim();
  if (externalBaseUrl) {
    await waitForExternalServer(externalBaseUrl);
    return {
      baseUrl: externalBaseUrl,
      stop: async () => {},
    };
  }

  const port = await getAvailablePort();
  const baseUrl = `http://${HOST}:${port}`;

  const nextBin = path.resolve(
    process.cwd(),
    "node_modules",
    "next",
    "dist",
    "bin",
    "next",
  );

  const logs: string[] = [];
  const serverProcess = spawn(
    process.execPath,
    [nextBin, "start", "-H", HOST, "-p", String(port)],
    {
      cwd: process.cwd(),
      detached: process.platform !== "win32",
      env: {
        ...loadDevelopmentEnv(),
        ...process.env,
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  serverProcess.stdout?.on("data", (chunk: Buffer) => {
    logs.push(chunk.toString());
  });
  serverProcess.stderr?.on("data", (chunk: Buffer) => {
    logs.push(chunk.toString());
  });

  try {
    await waitForServer(baseUrl, serverProcess, () => logs.join(""));
  } catch (error) {
    await stopServer(serverProcess);
    throw error;
  }

  return {
    baseUrl,
    stop: () => stopServer(serverProcess),
  };
}
