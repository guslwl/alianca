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

function getClientConfig(): ClientConfig {
  const ssl = getSSLConfig();

  if (process.env.POSTGRES_HOST) {
    return {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT || 5432),
      user: process.env.POSTGRES_USER,
      database: process.env.POSTGRES_DB,
      password: process.env.POSTGRES_PASSWORD,
      ssl,
    };
  }

  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ssl,
    };
  }

  throw new Error(
    "Database configuration is missing. Set POSTGRES_HOST or DATABASE_URL.",
  );
}

export async function getNewClient(): Promise<Client> {
  const client = new Client(getClientConfig());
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
};

export default database;
