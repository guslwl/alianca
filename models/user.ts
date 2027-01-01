import { z } from "zod";
import database, { type QueryExecutor } from "@/infra/database";
import { NotFoundError, ValidationError } from "@/infra/errors";

export interface User {
  id: string;
  email: string;
  name: string | null;
  timezone: string;
  createdAt: Date;
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  timezone: string;
  created_at: Date;
}

const USER_COLUMNS = "id, email, name, timezone, created_at";

function mapUserRow(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    timezone: row.timezone,
    createdAt: new Date(row.created_at),
  };
}

export const emailSchema = z
  .string()
  .trim()
  .max(254, "O e-mail deve ter até 254 caracteres.")
  .pipe(z.email("Informe um e-mail válido."))
  .refine((email) => {
    const [local, domain] = email.split("@");
    return (
      local.length <= 64 &&
      !!domain &&
      domain.split(".").every((label) => label.length <= 63)
    );
  }, "Informe um e-mail válido.")
  .transform((email) => email.toLowerCase());

export function normalizeEmail(rawEmail: string): string {
  return rawEmail.trim().toLowerCase();
}

export async function findOneById(
  id: string,
  client?: QueryExecutor,
): Promise<User | null> {
  const result = await database.query<UserRow>(
    {
      text: `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 LIMIT 1;`,
      values: [id],
    },
    client,
  );

  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function findOneByEmail(
  rawEmail: string,
  client?: QueryExecutor,
): Promise<User | null> {
  const email = normalizeEmail(rawEmail);
  const result = await database.query<UserRow>(
    {
      text: `SELECT ${USER_COLUMNS} FROM users WHERE email = $1 LIMIT 1;`,
      values: [email],
    },
    client,
  );

  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function findOrCreateByEmail(
  rawEmail: string,
  client?: QueryExecutor,
): Promise<User> {
  const email = normalizeEmail(rawEmail);

  const inserted = await database.query<UserRow>(
    {
      text: `
        INSERT INTO users (email)
        VALUES ($1)
        ON CONFLICT (email) DO NOTHING
        RETURNING ${USER_COLUMNS};
      `,
      values: [email],
    },
    client,
  );

  const insertedRow = inserted.rows[0];
  if (insertedRow) {
    return mapUserRow(insertedRow);
  }

  const existing = await findOneByEmail(email, client);
  if (!existing) {
    throw new Error("Failed to load user after upsert.");
  }

  return existing;
}

export async function updateName(
  userId: string,
  rawName: string,
  client?: QueryExecutor,
): Promise<User> {
  const name = rawName.trim();
  if (name.length < 1 || name.length > 80) {
    throw new ValidationError({
      message: "O nome deve ter entre 1 e 80 caracteres.",
    });
  }

  const result = await database.query<UserRow>(
    {
      text: `
        UPDATE users
        SET name = $2
        WHERE id = $1
        RETURNING ${USER_COLUMNS};
      `,
      values: [userId, name],
    },
    client,
  );

  const row = result.rows[0];
  if (!row) {
    throw new NotFoundError({ message: "Usuário não encontrado." });
  }

  return mapUserRow(row);
}

const user = {
  normalizeEmail,
  findOneById,
  findOneByEmail,
  findOrCreateByEmail,
  updateName,
};

export default user;
