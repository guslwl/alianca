import { z } from "zod";
import { ConflictError } from "@/infra/errors";
import {
  assertCan,
  membershipOutput,
  type AuthenticatedActor,
} from "@/models/authorization";
import { anchorGoalSchema, createAnchor } from "@/models/goal";
import { saveMemberName, withCurrentGroup } from "@/models/group";
import { memberName } from "@/models/user";
import { requiredText } from "@/models/validation";

import {
  acceptsMembersSQL,
  firstEligibleCycleForGroupSQL,
} from "@/models/group-calendar";

export const onboardingSchema = z.strictObject({
  membership_id: z.uuid(),
  name: memberName.optional(),
  terms_accepted: z.literal(true, "Aceite o Termo da Aliança para continuar."),
  anchor_goal: anchorGoalSchema,
  letter_content: requiredText(20, 10000),
  hope_note: requiredText(1, 2000).optional(),
});

export function getOnboarding(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (_client, current, group) => {
      assertCan(current, "complete:onboarding", { groupId });
      return {
        group,
        name: current.user.name,
        membership: membershipOutput(current.membership),
      };
    },
  );
}

export function completeOnboarding(
  actor: AuthenticatedActor,
  groupId: string,
  data: z.infer<typeof onboardingSchema>,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      assertCan(current, "complete:onboarding", { groupId });
      if (current.membership.id !== data.membership_id)
        throw new ConflictError({
          message: "O vínculo mudou. Abra a preparação novamente.",
        });
      await saveMemberName(client, current, data.name);
      const anchor_goal_id = await createAnchor(
        client,
        current,
        group,
        data.anchor_goal,
      );

      const {
        rows: [activation],
      } = await client.query<{ first_eligible_cycle_number: number }>(
        `UPDATE group_members m
       SET terms_accepted_at = statement_timestamp(), letter_content = $2,
           letter_sealed_at = statement_timestamp(), hope_note = $3,
           status = 'active', activated_at = statement_timestamp(),
           first_eligible_cycle_number = ${firstEligibleCycleForGroupSQL}
       FROM groups g CROSS JOIN (SELECT statement_timestamp() AS activation_time) clock
       WHERE m.id = $1 AND g.id = m.group_id AND m.status = 'preparing'
         AND m.letter_sealed_at IS NULL AND ${acceptsMembersSQL}
       RETURNING m.first_eligible_cycle_number`,
        [current.membership.id, data.letter_content, data.hope_note],
      );
      if (!activation)
        throw new ConflictError({
          message: "O grupo não aceita novos integrantes.",
        });
      return {
        anchor_goal_id,
        membership: membershipOutput({
          ...current.membership,
          status: "active",
          firstEligibleCycleNumber: activation.first_eligible_cycle_number,
        }),
      };
    },
  );
}
