import { NextResponse } from "next/server";
import database from "@/infra/database";

export const dynamic = "force-dynamic";

interface DatabaseStatusRow {
  version: string;
  max_connections: number;
  opened_connections: number;
}

export async function GET(): Promise<NextResponse> {
  const updatedAt = new Date().toISOString();

  try {
    const result = await database.query<DatabaseStatusRow>(`
      SELECT
        current_setting('server_version') AS version,
        current_setting('max_connections')::int AS max_connections,
        (
          SELECT count(*)::int
          FROM pg_stat_activity
          WHERE datname = current_database()
        ) AS opened_connections;
    `);

    const databaseStatus = result.rows[0];
    if (!databaseStatus) {
      throw new Error("Database status query returned no rows.");
    }

    return NextResponse.json(
      {
        updated_at: updatedAt,
        dependencies: {
          database: {
            version: databaseStatus.version,
            max_connections: databaseStatus.max_connections,
            opened_connections: databaseStatus.opened_connections,
          },
        },
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to fetch database status:", error);
    return NextResponse.json(
      { error: "Failed to retrieve service status." },
      { status: 500 },
    );
  }
}
