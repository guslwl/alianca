import {
  Client,
  type ClientConfig,
  type QueryConfig,
  type QueryResult,
  type QueryResultRow,
} from "pg";

function getSSLConfig(): ClientConfig["ssl"] {
  if (process.env.POSTGRES_CA) {
    return { ca: process.env.POSTGRES_CA };
  }

  if (process.env.POSTGRES_SSL === "true") {
    return true;
  }

  if (process.env.POSTGRES_SSL === "false") {
    return false;
  }

  return undefined;
}

export function normalizeDatabaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    throw new Error(
      "Invalid DATABASE_URL: value must not be wrapped in quotes and must start with postgres:// or postgresql://.",
    );
  }

  if (/^psql\s+/i.test(trimmed)) {
    throw new Error(
      "Invalid DATABASE_URL: remove the leading 'psql' command; value must start with postgres:// or postgresql://.",
    );
  }

  if (/^DATABASE_URL\s*=/i.test(trimmed)) {
    throw new Error(
      "Invalid DATABASE_URL: remove the leading 'DATABASE_URL=' prefix; value must start with postgres:// or postgresql://.",
    );
  }

  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new Error(
      "Invalid DATABASE_URL: value must start with postgres:// or postgresql://.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      "Invalid DATABASE_URL: malformed URL (ensure special characters in credentials are percent-encoded).",
    );
  }

  if (!parsed.hostname) {
    throw new Error("Invalid DATABASE_URL: hostname is missing.");
  }

  return trimmed;
}

export function getClientConfig(): ClientConfig {
  const ssl = getSSLConfig();
  const postgresHost = process.env.POSTGRES_HOST?.trim();

  if (postgresHost) {
    return {
      host: postgresHost,
      port: Number(process.env.POSTGRES_PORT || 5432),
      user: process.env.POSTGRES_USER,
      database: process.env.POSTGRES_DB,
      password: process.env.POSTGRES_PASSWORD,
      ssl,
    };
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    return {
      connectionString: normalizeDatabaseUrl(databaseUrl),
      ssl,
    };
  }

  throw new Error(
    "Database configuration is missing. Set POSTGRES_HOST or DATABASE_URL.",
  );
}

export function getDirectClientConfig(): ClientConfig {
  const directDatabaseUrl = process.env.DIRECT_DATABASE_URL?.trim();
  if (directDatabaseUrl) {
    return {
      connectionString: normalizeDatabaseUrl(directDatabaseUrl),
      ssl: getSSLConfig(),
    };
  }

  return getClientConfig();
}

export async function getNewClient(): Promise<Client> {
  const client = new Client(getClientConfig());
  await client.connect();
  return client;
}

export async function getNewDirectClient(): Promise<Client> {
  const client = new Client(getDirectClientConfig());
  await client.connect();
  return client;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  queryObject: string | QueryConfig,
): Promise<QueryResult<T>> {
  let client: Client | undefined;

  try {
    client = await getNewClient();
    return await client.query<T>(queryObject);
  } finally {
    await client?.end();
  }
}

const database = {
  query,
  getNewClient,
  getNewDirectClient,
};

export default database;
