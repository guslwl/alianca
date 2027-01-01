import { z } from "zod";
import type { QueryExecutor } from "@/infra/database";
import { ValidationError } from "@/infra/errors";
import { assertCan } from "@/models/authorization";
import type { Group, MemberActor } from "@/models/group";
import { localDate, requiredText } from "@/models/validation";

const amount = z
  .number()
  .min(-9999999999.99)
  .max(9999999999.99)
  .refine(
    (value) => Number(value.toFixed(2)) === value,
    "Use no máximo duas casas decimais.",
  );
const common = {
  title: requiredText(3, 140),
  deadline_at: localDate.optional(),
  why_context: requiredText(1, 2000).optional(),
  why_is_public: z.boolean().default(false),
  private_notes: requiredText(1, 5000).optional(),
};

export const anchorGoalSchema = z
  .discriminatedUnion("measurement_type", [
    z.strictObject({
      ...common,
      measurement_type: z.literal("numeric"),
      direction: z.enum(["increase", "decrease"]),
      baseline_value: amount,
      target_value: amount,
      unit: requiredText(1, 40),
    }),
    z.strictObject({
      ...common,
      measurement_type: z.literal("milestones"),
      milestones: z.array(requiredText(1, 140)).min(2).max(10),
    }),
  ])
  .refine(
    (goal) =>
      goal.measurement_type !== "numeric" ||
      (goal.direction === "increase"
        ? goal.target_value > goal.baseline_value
        : goal.target_value < goal.baseline_value),
    "O alvo precisa seguir a direção escolhida.",
  );

export async function createAnchor(
  client: QueryExecutor,
  actor: MemberActor,
  group: Group,
  goal: z.infer<typeof anchorGoalSchema>,
) {
  assertCan(actor, "create:goal", { groupId: group.id });
  const numeric = goal.measurement_type === "numeric" ? goal : null;
  const {
    rows: [anchor],
  } = await client.query<{ id: string }>(
    `WITH deadline AS (
       SELECT COALESCE(($8::date + time '09:00') AT TIME ZONE $9, $10::timestamptz) AS value
     )
     INSERT INTO goals (
       group_member_id, is_anchor, title, measurement_type, direction,
       baseline_value, target_value, current_value, unit,
       deadline_at, why_context, why_is_public, private_notes
     )
     SELECT $1, true, $2, $3, $4, $5, $6, $5, $7, value, $11, $12, $13
     FROM deadline WHERE statement_timestamp() < value AND value <= $10
     RETURNING id`,
    [
      actor.membership.id,
      goal.title,
      goal.measurement_type,
      numeric?.direction,
      numeric?.baseline_value,
      numeric?.target_value,
      numeric?.unit,
      goal.deadline_at,
      group.timezone,
      group.ends_at,
      goal.why_context,
      goal.why_is_public,
      goal.private_notes,
    ],
  );
  if (!anchor)
    throw new ValidationError({
      message:
        "O prazo da meta deve ser futuro e respeitar o encerramento do grupo.",
    });
  if (goal.measurement_type === "milestones") {
    await client.query(
      `INSERT INTO goal_milestones (goal_id, title, position)
       SELECT $1, title, ordinal - 1 FROM unnest($2::text[]) WITH ORDINALITY AS step(title, ordinal)`,
      [anchor.id, goal.milestones],
    );
  }
  return anchor.id;
}
