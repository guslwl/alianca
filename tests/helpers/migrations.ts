export function fetchMigrations(baseUrl: string, method: "GET" | "POST") {
  const secret = process.env.MIGRATIONS_SECRET;
  if (!secret) throw new Error("Missing test migration secret.");
  return fetch(`${baseUrl}/api/v1/migrations`, {
    method,
    headers: { Authorization: `Bearer ${secret}` },
  });
}

export async function migrateTestDatabase(baseUrl: string) {
  const response = await fetchMigrations(baseUrl, "POST");
  await response.body?.cancel();
  if (!response.ok)
    throw new Error(`Migration setup failed with HTTP ${response.status}.`);
}
