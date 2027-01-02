import { randomBytes } from "node:crypto";
import { z } from "zod";
import database, { type QueryExecutor } from "@/infra/database";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/infra/errors";
import {
  assertCan,
  membershipOutput,
  type ActorMembership,
  type AuthenticatedActor,
  type GroupStatus,
} from "@/models/authorization";
import { memberName, updateName } from "@/models/user";
import { localDate, requiredText } from "@/models/validation";

import { acceptsMembersSQL, fitsFirstWindowSQL } from "@/models/group-calendar";
import { createFirstCycle } from "@/models/cycle";
import { closeExpiredGroups } from "@/models/group-expiry";

const timezones = new Set<string>([
  "UTC",
  ...Intl.supportedValuesOf("timeZone"),
]);
export const createGroupSchema = z.strictObject({
  name: requiredText(2, 60),
  user_name: memberName.optional(),
  timezone: z
    .string()
    .refine((zone) => timezones.has(zone), "Fuso horário inválido.")
    .default("America/Sao_Paulo"),
  ends_at: localDate.optional(),
});

export interface Group {
  id: string;
  name: string;
  status: GroupStatus;
  timezone: string;
  ends_at: Date;
  started_at: Date | null;
}

const groupColumns = "id, name, status, timezone, ends_at, started_at";
const currentStatuses = "status IN ('preparing', 'active')";
const membershipColumns = `id, group_id AS "groupId", role, status,
  first_eligible_cycle_number AS "firstEligibleCycleNumber"`;

export type MemberActor = AuthenticatedActor & { membership: ActorMembership };

export async function saveMemberName(
  client: QueryExecutor,
  actor: AuthenticatedActor,
  name?: string,
) {
  if (name) await updateName(actor.user.id, name, client);
  else if (!actor.user.name)
    throw new ValidationError({ message: "Informe seu nome." });
}

type GroupAccessMode = "read" | "member-write" | "write";

// Group lifecycle changes lock the group exclusively; member-scoped writes
// take FOR SHARE on the group and FOR UPDATE only on the member row.
export function withCurrentGroup<T>(
  actor: AuthenticatedActor,
  groupId: string,
  access: GroupAccessMode,
  run: (client: QueryExecutor, actor: MemberActor, group: Group) => Promise<T>,
) {
  const groupLock = access === "write" ? "FOR UPDATE" : "FOR SHARE";
  const memberLock = access === "read" ? "FOR SHARE" : "FOR UPDATE";
  const member = actor.membership;
  return database.withTransaction(async (client) => {
    if (member?.groupId !== groupId) {
      // Access modes describe locks. Even comments and reactions use "read".
      const ended = await client.query(
        `SELECT 1 FROM group_members m JOIN groups g ON g.id = m.group_id
           WHERE m.group_id = $1 AND m.user_id = $2 AND g.ends_at <= statement_timestamp()
             AND m.left_at IS NULL AND m.status IN ('active', 'preparing', 'archived')`,
        [groupId, actor.user.id],
      );
      if (ended.rowCount)
        throw new ConflictError({ message: "O grupo já terminou." });
      throw new ForbiddenError();
    }
    const {
      rows: [group],
    } = await client.query<Group>(
      `SELECT ${groupColumns} FROM groups WHERE id = $1 ${groupLock}`,
      [groupId],
    );
    if (!group) throw new NotFoundError();
    const {
      rows: [membership],
    } = await client.query<ActorMembership & { ended: boolean }>(
      `SELECT ${membershipColumns}, statement_timestamp() >= $4 AS ended FROM group_members
       WHERE id = $1 AND group_id = $2 AND user_id = $3 AND ${currentStatuses}
       ${memberLock}`,
      [member.id, groupId, actor.user.id, group.ends_at],
    );
    if (!membership) throw new ForbiddenError();
    if (membership.ended)
      throw new ConflictError({ message: "O grupo já terminou." });
    return run(client, { user: actor.user, membership }, group);
  });
}

async function join(
  client: QueryExecutor,
  groupId: string,
  userId: string,
  role: ActorMembership["role"],
) {
  await closeExpiredGroups(client, userId);
  const {
    rows: [member],
  } = await client.query<ActorMembership>(
    `INSERT INTO group_members (group_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) WHERE ${currentStatuses} DO NOTHING
     RETURNING ${membershipColumns}`,
    [groupId, userId, role],
  );
  if (!member)
    throw new ConflictError({ message: "Você já participa de um grupo." });
  return membershipOutput(member);
}

function newInviteCode() {
  return randomBytes(32).toString("base64url");
}

// Even the earliest possible Friday window needs until Tuesday 00:00
// local time for grace, plus the 48-hour buffer before letters open.
async function fitsFirstWindow(client: QueryExecutor, groupId: string) {
  const {
    rows: [result],
  } = await client.query<{ fits: boolean }>(
    `SELECT ${fitsFirstWindowSQL} AS fits FROM groups g WHERE id = $1`,
    [groupId],
  );
  return result.fits;
}

export function createGroup(
  actor: AuthenticatedActor,
  input: z.infer<typeof createGroupSchema>,
) {
  assertCan(actor, "create:group");
  return database.withTransaction(async (client) => {
    await saveMemberName(client, actor, input.user_name);
    const invite_code = newInviteCode();
    const {
      rows: [group],
    } = await client.query<Group>(
      `WITH calendar AS (SELECT (now() AT TIME ZONE $2)::date AS today),
       dates AS (
         SELECT COALESCE($3::date, CASE WHEN extract(month FROM today) = 12
           THEN (today + interval '1 year')::date
           ELSE make_date(extract(year FROM today)::int, 12, 31) END) AS last_day
         FROM calendar
       )
       INSERT INTO groups (name, timezone, ends_at, invite_code)
       SELECT $1, $2, (last_day + time '09:00') AT TIME ZONE $2, $4 FROM dates
       RETURNING ${groupColumns}`,
      [input.name, input.timezone, input.ends_at, invite_code],
    );
    if (!(await fitsFirstWindow(client, group.id)))
      throw new ValidationError({
        message:
          "Escolha uma data de encerramento que permita pelo menos um check-in e dois dias de intervalo.",
      });
    const membership = await join(client, group.id, actor.user.id, "owner");
    return { group, membership, invite_code };
  });
}

export function getGroup(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "read:group", { groupId });
      const { rows: members } = await client.query<{
        id: string;
        name: string | null;
        role: ActorMembership["role"];
        status: ActorMembership["status"];
      }>(
        `SELECT m.id, u.name, m.role, m.status
        FROM group_members m JOIN users u ON u.id = m.user_id
        WHERE m.group_id = $1 AND m.${currentStatuses}
        ORDER BY m.joined_at, m.id`,
        [groupId],
      );
      return { group, members };
    },
  );
}

export function groupInvite(
  actor: AuthenticatedActor,
  groupId: string,
  rotate: boolean,
) {
  return withCurrentGroup(
    actor,
    groupId,
    rotate ? "write" : "read",
    async (client, current, group) => {
      assertCan(current, rotate ? "rotate:invite_code" : "read:invite_code", {
        groupId,
        groupStatus: group.status,
      });
      const result = await client.query<{ invite_code: string }>(
        rotate
          ? `UPDATE groups g SET invite_code = $2 WHERE id = $1 AND ${acceptsMembersSQL} RETURNING invite_code`
          : `SELECT invite_code FROM groups g WHERE id = $1 AND ${acceptsMembersSQL}`,
        rotate ? [groupId, newInviteCode()] : [groupId],
      );
      if (!result.rows[0])
        throw new ConflictError({
          message: "O grupo não aceita novos integrantes.",
        });
      return result.rows[0];
    },
  );
}

async function findInvite(token: string, client?: QueryExecutor) {
  if (!/^[\w-]{43}$/.test(token)) throw new NotFoundError();
  const {
    rows: [group],
  } = await database.query<Group>(
    {
      text: `SELECT ${groupColumns} FROM groups g WHERE invite_code = $1
      AND ${acceptsMembersSQL} ${client ? "FOR UPDATE" : ""}`,
      values: [token],
    },
    client,
  );
  if (!group)
    throw new NotFoundError({ message: "Convite inválido ou expirado." });
  return group;
}

export async function previewInvite(actor: AuthenticatedActor, token: string) {
  assertCan(actor, "accept:invite");
  return { group: await findInvite(token) };
}

export function acceptInvite(actor: AuthenticatedActor, token: string) {
  assertCan(actor, "accept:invite");
  return database.withTransaction(async (client) => {
    const group = await findInvite(token, client);
    const {
      rows: [capacity],
    } = await client.query<{ full: boolean }>(
      `SELECT (SELECT count(*) FROM group_members WHERE group_id = g.id AND ${currentStatuses}) >= 8 AS full
       FROM groups g WHERE g.id = $1 AND ${acceptsMembersSQL}`,
      [group.id],
    );
    // This statement starts after the invite lock has been acquired.
    if (!capacity)
      throw new NotFoundError({ message: "Convite inválido ou expirado." });
    if (capacity.full)
      throw new ConflictError({ message: "O grupo já tem oito integrantes." });
    const membership = await join(client, group.id, actor.user.id, "member");
    return { group, membership };
  });
}

export function startGroup(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      assertCan(current, "start:group", { groupId, groupStatus: group.status });
      const {
        rows: [ready],
      } = await client.query<{ enough: boolean }>(
        `SELECT count(*) >= 2 AS enough
       FROM group_members m JOIN users u ON u.id = m.user_id
       WHERE m.group_id = $1 AND m.status = 'active' AND u.name IS NOT NULL
         AND m.terms_accepted_at IS NOT NULL AND m.letter_sealed_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM goals g WHERE g.group_member_id = m.id
                     AND g.is_anchor AND g.status = 'active')`,
        [groupId],
      );
      if (!ready.enough)
        throw new ConflictError({
          message:
            "Pelo menos dois integrantes precisam concluir a preparação.",
        });
      const {
        rows: [started],
      } = await client.query<Group>(
        `UPDATE groups SET status = 'active', started_at = statement_timestamp()
       WHERE id = $1 RETURNING ${groupColumns}`,
        [groupId],
      );
      await createFirstCycle(client, groupId);
      return { group: started };
    },
  );
}

export function cancelGroup(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      assertCan(current, "cancel:group", {
        groupId,
        groupStatus: group.status,
      });
      await client.query(
        `UPDATE group_members SET status = 'archived', left_at = now()
                        WHERE group_id = $1 AND ${currentStatuses}`,
        [groupId],
      );
      await client.query(
        "UPDATE groups SET status = 'canceled' WHERE id = $1",
        [groupId],
      );
      return { ok: true };
    },
  );
}

export function leaveGroup(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(actor, groupId, "write", async (client, current) => {
    assertCan(current, "leave:group", { groupId });
    await client.query(
      "UPDATE group_members SET status = 'left', left_at = now() WHERE id = $1",
      [current.membership.id],
    );
    if (current.membership.role === "owner") {
      const promoted = await client.query(
        `UPDATE group_members SET role = 'owner' WHERE id = (
           SELECT id FROM group_members WHERE group_id = $1 AND ${currentStatuses}
           ORDER BY (status = 'active') DESC, joined_at, id LIMIT 1
         )`,
        [groupId],
      );
      if (!promoted.rowCount) {
        await client.query(
          `UPDATE groups SET status = CASE WHEN status = 'draft' THEN 'canceled' ELSE 'completed' END
                            WHERE id = $1`,
          [groupId],
        );
      } else {
        await client.query("UPDATE groups SET invite_code = $2 WHERE id = $1", [
          groupId,
          newInviteCode(),
        ]);
      }
    }
    return { ok: true };
  });
}
// Shared by the owner's screen and the mutation. An eligible check-in after
// the two missed windows cancels the suggestion, even during the grace period.
const inactiveMemberSQL = `m.role='member' AND (
 (m.status='preparing' AND m.joined_at <= statement_timestamp()-interval '7 days')
 OR (m.status='active' AND (
   SELECT count(*)=2 AND bool_and(NOT EXISTS (
     SELECT 1 FROM check_ins ci JOIN check_in_cycles c ON c.id=ci.cycle_id
      WHERE ci.group_member_id=m.id AND c.cycle_number>=recent.cycle_number
   ))
   FROM (
     SELECT cycle_number FROM check_in_cycles
     WHERE group_id=m.group_id AND cycle_number >= m.first_eligible_cycle_number
       AND grace_ends_at<=statement_timestamp()
     ORDER BY cycle_number DESC LIMIT 2
   ) recent
 ))
)`;

export function inactiveMembers(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "archive:member", {
        groupId,
        groupStatus: group.status,
      });
      const { rows } = await client.query<{ id: string }>(
        `SELECT m.id FROM group_members m WHERE m.group_id=$1 AND statement_timestamp()<$2 AND ${inactiveMemberSQL}`,
        [groupId, group.ends_at],
      );
      return rows.map((m) => m.id);
    },
  );
}

export function archiveMember(
  actor: AuthenticatedActor,
  groupId: string,
  memberId: string,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      assertCan(current, "archive:member", {
        groupId,
        groupStatus: group.status,
      });
      const result = await client.query(
        `UPDATE group_members m SET status='archived',left_at=statement_timestamp()
     WHERE m.group_id=$1 AND m.id=$2 AND statement_timestamp()<$3 AND ${inactiveMemberSQL}`,
        [groupId, memberId, group.ends_at],
      );
      if (!result.rowCount)
        throw new ConflictError({
          message:
            "Este integrante não está disponível para arquivamento. Atualize o grupo.",
        });
      await client.query("UPDATE groups SET invite_code=$2 WHERE id=$1", [
        groupId,
        newInviteCode(),
      ]);
      return { ok: true };
    },
  );
}
