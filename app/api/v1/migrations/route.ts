import path from "node:path";
import { NextResponse } from "next/server";
import { runner } from "node-pg-migrate";
import database from "@/infra/database";

export const dynamic = "force-dynamic";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "infra", "migrations");
const MIGRATIONS_TABLE = "pgmigrations";

type RunnerMigration = Awaited<ReturnType<typeof runner>>[number];

interface MigrationResponseItem {
  path: string;
  name: string;
  timestamp: number;
}

function formatMigration(migration: RunnerMigration): MigrationResponseItem {
  return {
    path: path.relative(process.cwd(), migration.path).replaceAll("\\", "/"),
    name: migration.name,
    timestamp: migration.timestamp,
  };
}

async function runMigrations(
  dryRun: boolean,
): Promise<MigrationResponseItem[]> {
  let dbClient:
    Awaited<ReturnType<typeof database.getNewDirectClient>> | undefined;

  try {
    dbClient = await database.getNewDirectClient();
    const migrations = await runner({
      dbClient,
      dryRun,
      dir: MIGRATIONS_DIR,
      direction: "up",
      migrationsTable: MIGRATIONS_TABLE,
      singleTransaction: true,
      log: () => {},
    });

    return migrations.map(formatMigration);
  } finally {
    await dbClient?.end();
  }
}

export async function GET(): Promise<NextResponse> {
  try {
    const pendingMigrations = await runMigrations(true);
    return NextResponse.json(pendingMigrations, { status: 200 });
  } catch (error) {
    console.error("Failed to list pending migrations:", error);
    return NextResponse.json(
      { error: "Failed to list pending migrations." },
      { status: 500 },
    );
  }
}

export async function POST(): Promise<NextResponse> {
  try {
    const migratedMigrations = await runMigrations(false);
    const status = migratedMigrations.length > 0 ? 201 : 200;
    return NextResponse.json(migratedMigrations, { status });
  } catch (error) {
    console.error("Failed to run migrations:", error);
    return NextResponse.json(
      { error: "Failed to run migrations." },
      { status: 500 },
    );
  }
}
