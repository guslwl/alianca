import path from "node:path";
import { NextResponse } from "next/server";
import { runner } from "node-pg-migrate";
import database from "@/infra/database";
import { migrationAccess } from "@/infra/migration-access";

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

async function handleMigrations(request: Request, dryRun: boolean) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  const access = migrationAccess(request);
  if (access === "unavailable") {
    return NextResponse.json(
      { error: "Migrations unavailable." },
      { status: 503, headers },
    );
  }
  if (access === "unauthorized") {
    headers.set("WWW-Authenticate", "Bearer");
    return NextResponse.json(
      { error: "Unauthorized." },
      { status: 401, headers },
    );
  }

  try {
    const migrations = await runMigrations(dryRun);
    const status = !dryRun && migrations.length > 0 ? 201 : 200;
    return NextResponse.json(migrations, { status, headers });
  } catch (error) {
    const message = dryRun
      ? "Failed to list pending migrations."
      : "Failed to run migrations.";
    console.error(message, error);
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export function GET(request: Request) {
  return handleMigrations(request, true);
}

export function POST(request: Request) {
  return handleMigrations(request, false);
}
