import { getTestEnvironment } from "@/tests/helpers/environment";
import { Client, type QueryResult, type QueryResultRow } from "pg";

export async function queryTestDatabase<
  T extends QueryResultRow = QueryResultRow,
>(text: string, values?: unknown[]): Promise<QueryResult<T>> {
  const client = new Client(getTestEnvironment().database);
  await client.connect();

  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
