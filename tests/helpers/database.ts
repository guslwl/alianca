import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import {
  Client,
  type ClientConfig,
  type QueryResult,
  type QueryResultRow,
} from "pg";

function getTestClientConfig(): ClientConfig {
  const envFilePath = path.resolve(process.cwd(), ".env.development");
  const fileEnv = fs.existsSync(envFilePath)
    ? parseEnv(fs.readFileSync(envFilePath, "utf8"))
    : {};

  const env = { ...fileEnv, ...process.env };
  const host = env.POSTGRES_HOST?.trim();

  if (host) {
    return {
      host,
      port: Number(env.POSTGRES_PORT || 5432),
      user: env.POSTGRES_USER,
      database: env.POSTGRES_DB,
      password: env.POSTGRES_PASSWORD,
    };
  }

  const connectionString =
    env.DIRECT_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (connectionString) {
    return { connectionString };
  }

  throw new Error(
    "Test database configuration is missing. Set POSTGRES_HOST, DIRECT_DATABASE_URL, or DATABASE_URL.",
  );
}

export async function queryTestDatabase<
  T extends QueryResultRow = QueryResultRow,
>(text: string, values?: unknown[]): Promise<QueryResult<T>> {
  const client = new Client(getTestClientConfig());
  await client.connect();

  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
