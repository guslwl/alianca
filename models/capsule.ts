import { z } from "zod";
import database from "@/infra/database";
import { ConflictError, ForbiddenError } from "@/infra/errors";
import {
  assertCan,
  can,
  type ActorMembership,
  type AuthenticatedActor,
} from "@/models/authorization";
import { withCurrentGroup } from "@/models/group";
import { requiredText } from "@/models/validation";

export const updateHopeNoteSchema = z.strictObject({
  hope_note: z.union([requiredText(1, 2000), z.null()]),
});

interface CapsuleDbRow {
  group_id: string;
  ends_at: Date;
  member_id: string;
  member_role: ActorMembership["role"];
  member_status: ActorMembership["status"];
  first_eligible_cycle_number: number | null;
  letter_sealed_at: Date;
  letter_unlocked: boolean;
  letter_content: string | null;
  has_hope_note: boolean;
  hope_note: string | null;
  now: Date;
}

export async function listOwnCapsules(actor: AuthenticatedActor) {
  const { rows } = await database.query<{
    id: string;
    name: string;
    timezone: string;
  }>({
    text: `SELECT g.id, g.name, g.timezone
           FROM groups g
           WHERE EXISTS (
             SELECT 1 FROM group_members m
             WHERE m.group_id = g.id AND m.user_id = $1
               AND m.letter_sealed_at IS NOT NULL
           )
           ORDER BY (g.id = $2) DESC, g.ends_at DESC, g.id`,
    values: [actor.user.id, actor.membership?.groupId ?? null],
  });
  return rows;
}

export async function getCapsule(
  actor: AuthenticatedActor,
  groupId: string,
  options: { revealHopeNote: boolean } = { revealHopeNote: false },
) {
  const {
    rows: [row],
  } = await database.query<CapsuleDbRow>({
    text: `SELECT
         g.id AS group_id,
         g.ends_at,
         m.id AS member_id,
         m.role AS member_role,
         m.status AS member_status,
         m.first_eligible_cycle_number,
         m.letter_sealed_at,
         (statement_timestamp() >= g.ends_at) AS letter_unlocked,
         CASE WHEN statement_timestamp() >= g.ends_at THEN m.letter_content ELSE NULL END AS letter_content,
         (m.hope_note IS NOT NULL) AS has_hope_note,
         CASE
           WHEN m.status = 'active' AND ($3::boolean OR statement_timestamp() >= g.ends_at)
             THEN m.hope_note
           WHEN m.status IN ('left', 'archived') AND statement_timestamp() >= g.ends_at
             THEN m.hope_note
           ELSE NULL
         END AS hope_note,
         statement_timestamp() AS now
       FROM groups g
       JOIN group_members m ON m.group_id = g.id
       WHERE g.id = $1 AND m.user_id = $2 AND m.letter_sealed_at IS NOT NULL
       ORDER BY (m.status = 'active') DESC, m.joined_at DESC, m.id DESC
       LIMIT 1`,
    values: [groupId, actor.user.id, options.revealHopeNote],
  });

  if (!row) {
    throw new ForbiddenError();
  }

  const effectiveActor: AuthenticatedActor = {
    user: actor.user,
    membership: {
      id: row.member_id,
      groupId: row.group_id,
      role: row.member_role,
      status: row.member_status,
      firstEligibleCycleNumber: row.first_eligible_cycle_number,
    },
  };

  const canReadLetter = can(effectiveActor, "read:letter", {
    groupId: row.group_id,
    ownerMemberId: row.member_id,
    groupEndsAt: row.ends_at,
    now: row.now,
  });

  const letterUnlocked = row.letter_unlocked && canReadLetter;
  const includeHopeNote =
    letterUnlocked ||
    (row.member_status === "active" && options.revealHopeNote);

  return {
    capsule: {
      group_id: row.group_id,
      ends_at: row.ends_at,
      letter_sealed_at: row.letter_sealed_at,
      letter_unlocked: letterUnlocked,
      letter_content: letterUnlocked ? row.letter_content : null,
      has_hope_note: row.has_hope_note,
      ...(includeHopeNote ? { hope_note: row.hope_note } : {}),
    },
  };
}

export function updateHopeNote(
  actor: AuthenticatedActor,
  groupId: string,
  input: z.infer<typeof updateHopeNoteSchema>,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "member-write",
    async (client, current, group) => {
      if (current.membership.status !== "active") {
        throw new ForbiddenError();
      }
      assertCan(current, "edit:hope_note", {
        groupId,
        ownerMemberId: current.membership.id,
      });
      if (group.status !== "draft" && group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      const result = await client.query(
        `UPDATE group_members
         SET hope_note = $2
         WHERE id = $1 AND statement_timestamp() < $3`,
        [current.membership.id, input.hope_note, group.ends_at],
      );
      if (!result.rowCount) {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      return {
        has_hope_note: input.hope_note !== null,
        hope_note: input.hope_note,
      };
    },
  );
}
