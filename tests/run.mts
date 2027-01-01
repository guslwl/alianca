import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import concurrently from "concurrently";

const HOST = "127.0.0.1";
const runId = randomBytes(8).toString("hex");
const project = "alianca-test-" + runId;
const database = "alianca_test_" + runId;
const defaults = parseEnv(readFileSync(".env.development", "utf8"));

function compose(...args: string[]) {
  return execFileSync(
    "docker",
    ["compose", "-f", "compose.yaml", "-p", project, ...args],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        POSTGRES_DB: database,
        POSTGRES_PORT: "0",
        EMAIL_SMTP_PORT: "0",
        MAILPIT_UI_PORT: "0",
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();
}

function publishedPort(service: string, port: number) {
  const address = compose("port", service, String(port));
  const match = /^127\.0\.0\.1:(\d+)$/.exec(address);
  if (!match) throw new Error("Expected a loopback port for " + service);
  return match[1];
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

try {
  compose("up", "-d", "--wait");
  const port = await getAvailablePort();
  const baseUrl = "http://" + HOST + ":" + port;
  let unconfiguredPort = await getAvailablePort();
  while (unconfiguredPort === port) unconfiguredPort = await getAvailablePort();
  const unconfiguredUrl = "http://" + HOST + ":" + unconfiguredPort;
  const pgPort = publishedPort("database", 5432);
  const dbUrl = new URL(defaults.DATABASE_URL!);
  dbUrl.hostname = HOST;
  dbUrl.port = pgPort;
  dbUrl.pathname = "/" + database;
  const env = {
    ...defaults,
    APP_ENV: "test",
    VERCEL: "0",
    RESEND_API_KEY: "",
    MIGRATIONS_SECRET: randomBytes(32).toString("hex"),
    CRON_SECRET: randomBytes(32).toString("hex"),
    TEST_RUN_ID: runId,
    TEST_BASE_URL: baseUrl,
    APP_URL: baseUrl,
    POSTGRES_DB: database,
    POSTGRES_HOST: HOST,
    POSTGRES_PORT: pgPort,
    DATABASE_URL: dbUrl.href,
    DIRECT_DATABASE_URL: dbUrl.href,
    EMAIL_SMTP_HOST: HOST,
    EMAIL_SMTP_PORT: publishedPort("mailpit", 1025),
    MAILPIT_API_URL: "http://" + HOST + ":" + publishedPort("mailpit", 8025),
  };
  const { result } = concurrently(
    [
      { name: "next", command: "next start -H " + HOST + " -p " + port, env },
      {
        name: "unconfigured",
        command: "next start -H " + HOST + " -p " + unconfiguredPort,
        env: {
          ...env,
          APP_URL: unconfiguredUrl,
          MIGRATIONS_SECRET: "",
          CRON_SECRET: "",
        },
      },
      {
        name: "tests",
        command: "vitest run",
        env: { ...env, TEST_UNCONFIGURED_URL: unconfiguredUrl },
      },
    ],
    {
      killOthersOn: ["success", "failure"],
      successCondition: "command-tests",
      hide: ["next", "unconfigured"],
    },
  );
  await result.catch(() => {
    process.exitCode = 1;
  });
} finally {
  compose("down", "--volumes");
}
