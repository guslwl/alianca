import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOST = "127.0.0.1";
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 200;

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

describe("Next.js production server", () => {
  let baseUrl = "";
  let serverProcess: ChildProcess | undefined;

  beforeAll(async () => {
    const port = await getAvailablePort();
    baseUrl = `http://${HOST}:${port}`;

    const nextBin = path.resolve(
      process.cwd(),
      "node_modules",
      "next",
      "dist",
      "bin",
      "next",
    );

    const logs: string[] = [];
    serverProcess = spawn(
      process.execPath,
      [nextBin, "start", "-H", HOST, "-p", String(port)],
      {
        cwd: process.cwd(),
        detached: process.platform !== "win32",
        env: { ...process.env, NODE_ENV: "production" },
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
      serverProcess = undefined;
      throw error;
    }
  }, STARTUP_TIMEOUT_MS + 5_000);

  afterAll(async () => {
    if (serverProcess) {
      await stopServer(serverProcess);
      serverProcess = undefined;
    }
  });

  it('returns 200 and renders "Em Construção" on the home page', async () => {
    const response = await fetch(`${baseUrl}/`);
    const html = await response.text();
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const visibleBody = (bodyMatch?.[1] ?? "").replace(
      /<script\b[^>]*>[\s\S]*?<\/script>/gi,
      "",
    );

    expect(response.status).toBe(200);
    expect(visibleBody).toContain("Em Construção");
  });

  it("returns 404 for a non-existent route", async () => {
    const response = await fetch(`${baseUrl}/endereco-que-nao-existe`);
    await response.body?.cancel();

    expect(response.status).toBe(404);
  });
});
