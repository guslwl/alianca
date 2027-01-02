import { ForbiddenError, UnauthorizedError } from "@/infra/errors";

export type MembershipRole = "owner" | "member";
export type MembershipStatus = "preparing" | "active" | "left" | "archived";
export type GroupStatus = "draft" | "active" | "completed" | "canceled";
export type CyclePhase = "scheduled" | "open" | "grace" | "closed";
export type CheckInEntryStatus =
  "on_track" | "stuck" | "breather" | "completed";

export interface ActorUser {
  id: string;
  email: string;
  name: string | null;
  timezone: string;
  createdAt: Date;
}

export interface ActorMembership {
  id: string;
  groupId: string;
  role: MembershipRole;
  status: MembershipStatus;
  firstEligibleCycleNumber: number | null;
}

export interface Actor {
  user: ActorUser | null;
  membership: ActorMembership | null;
}

export interface AuthenticatedActor extends Actor {
  user: ActorUser;
}

export function membershipOutput(member: ActorMembership) {
  return {
    id: member.id,
    group_id: member.groupId,
    role: member.role,
    status: member.status,
    first_eligible_cycle_number: member.firstEligibleCycleNumber,
  };
}

interface GroupResource {
  groupId: string;
}

interface MemberResource extends GroupResource {
  ownerMemberId: string;
}

interface CycleResource extends GroupResource {
  cyclePhase: CyclePhase;
  cycleNumber: number;
}

interface PeerResource extends MemberResource {
  cyclePhase: CyclePhase;
  viewerSubmittedCheckIn: boolean;
}

export type AuthorizationRequest =
  | [feature: "read:self" | "update:self" | "create:group" | "accept:invite"]
  | [
      feature:
        | "complete:onboarding"
        | "leave:group"
        | "read:group"
        | "read:mural"
        | "create:goal",
      resource: GroupResource,
    ]
  | [
      feature:
        | "archive:member"
        | "start:group"
        | "cancel:group"
        | "rotate:invite_code"
        | "read:invite_code",
      resource: GroupResource & { groupStatus: GroupStatus },
    ]
  | [feature: "create:checkin", resource: CycleResource]
  | [feature: "edit:checkin", resource: CycleResource & MemberResource]
  | [feature: "read:peer_checkin", resource: PeerResource]
  | [
      feature: "read:peer_entry",
      resource: PeerResource & {
        entryStatus: CheckInEntryStatus;
        entryRequestedHelp: boolean;
      },
    ]
  | [
      feature: "update:goal" | "read:goal_private_notes" | "edit:hope_note",
      resource: MemberResource,
    ]
  | [
      feature: "read:letter",
      resource: MemberResource & { groupEndsAt: Date; now?: Date },
    ];

export type AuthorizationFeature = AuthorizationRequest[0];

export interface GoalRecord extends GroupResource {
  id: string;
  groupMemberId: string;
  isAnchor: boolean;
  status: "active" | "completed" | "archived";
  title: string;
  measurementType: "numeric" | "milestones";
  direction: "increase" | "decrease" | null;
  baselineValue: number | null;
  targetValue: number | null;
  currentValue: number | null;
  unit: string | null;
  deadlineAt: Date;
  whyContext: string | null;
  whyIsPublic: boolean;
  privateNotes: string | null;
  passesRemaining: number;
}

export type VeiledGoalDTO = Pick<
  GoalRecord,
  "id" | "groupMemberId" | "isAnchor" | "title"
>;

export interface PublicGoalDTO {
  id: string;
  groupMemberId: string;
  isAnchor: boolean;
  status: "active" | "completed" | "archived";
  title: string;
  measurementType: "numeric" | "milestones";
  direction: "increase" | "decrease" | null;
  baselineValue: number | null;
  targetValue: number | null;
  currentValue: number | null;
  unit: string | null;
  deadlineAt: Date;
  whyContext: string | null;
  whyIsPublic: boolean;
  passesRemaining: number;
}

export interface OwnerGoalDTO extends PublicGoalDTO {
  privateNotes: string | null;
}

export function createAnonymousActor(): Actor {
  return { user: null, membership: null };
}

export function createActor(
  user: ActorUser,
  membership: ActorMembership | null = null,
): Actor {
  return { user, membership };
}

function hasCurrentMembership(membership: ActorMembership | null): boolean {
  return (
    membership !== null &&
    (membership.status === "preparing" || membership.status === "active")
  );
}

export function can(
  actor: Actor,
  ...[feature, resource]: AuthorizationRequest
): boolean {
  if (!actor.user) return false;
  const membership = actor.membership;
  switch (feature) {
    case "read:self":
    case "update:self":
      return true;
    case "create:group":
    case "accept:invite":
      return !hasCurrentMembership(membership);
  }

  if (
    !membership ||
    !resource?.groupId ||
    membership.groupId !== resource.groupId
  ) {
    return false;
  }

  // A former member still owns their letter after leaving the group.
  if (feature === "read:letter") {
    return (
      resource.ownerMemberId === membership.id &&
      !!resource.groupEndsAt &&
      (resource.now ?? new Date()).getTime() >= resource.groupEndsAt.getTime()
    );
  }
  if (!hasCurrentMembership(membership)) return false;

  const active = membership.status === "active";
  switch (feature) {
    case "complete:onboarding":
      return membership.status === "preparing";
    case "archive:member":
      return (
        active &&
        membership.role === "owner" &&
        (resource.groupStatus === "active" || resource.groupStatus === "draft")
      );
    case "start:group":
    case "cancel:group":
      return membership.role === "owner" && resource.groupStatus === "draft";
    case "read:invite_code":
    case "rotate:invite_code":
      return (
        membership.role === "owner" &&
        (resource.groupStatus === "draft" || resource.groupStatus === "active")
      );
    case "leave:group":
    case "create:goal":
      return true;
    case "read:group":
    case "read:mural":
      return active;
    case "create:checkin":
    case "edit:checkin":
      return (
        active &&
        membership.firstEligibleCycleNumber !== null &&
        Number.isInteger(resource.cycleNumber) &&
        resource.cycleNumber >= membership.firstEligibleCycleNumber &&
        (resource.cyclePhase === "open" || resource.cyclePhase === "grace") &&
        (feature === "create:checkin" ||
          resource.ownerMemberId === membership.id)
      );
    case "read:peer_checkin":
    case "read:peer_entry":
      if (!active || !resource.ownerMemberId) return false;
      if (resource.cyclePhase === "closed") return true;
      if (resource.cyclePhase !== "open" && resource.cyclePhase !== "grace")
        return false;
      return (
        resource.ownerMemberId === membership.id ||
        resource.viewerSubmittedCheckIn === true ||
        (feature === "read:peer_entry" &&
          resource.entryStatus === "stuck" &&
          resource.entryRequestedHelp === true)
      );
    case "update:goal":
    case "read:goal_private_notes":
    case "edit:hope_note":
      return resource.ownerMemberId === membership.id;
  }
}

export function assertCan(
  actor: Actor,
  ...request: AuthorizationRequest
): void {
  if (!actor.user) throw new UnauthorizedError();
  if (!can(actor, ...request)) throw new ForbiddenError();
}

export function filterGoalOutput(
  actor: Actor,
  goal: GoalRecord,
  cycle?: Pick<PeerResource, "cyclePhase" | "viewerSubmittedCheckIn">,
): OwnerGoalDTO | PublicGoalDTO | VeiledGoalDTO {
  const isOwner = can(actor, "read:goal_private_notes", {
    groupId: goal.groupId,
    ownerMemberId: goal.groupMemberId,
  });
  if (!isOwner) {
    assertCan(actor, "read:group", { groupId: goal.groupId });
    const unlocked =
      cycle?.cyclePhase === "scheduled" ||
      cycle?.cyclePhase === "closed" ||
      ((cycle?.cyclePhase === "open" || cycle?.cyclePhase === "grace") &&
        cycle.viewerSubmittedCheckIn === true);
    if (!unlocked) {
      return {
        id: goal.id,
        groupMemberId: goal.groupMemberId,
        isAnchor: goal.isAnchor,
        title: goal.title,
      };
    }
  }

  const base: PublicGoalDTO = {
    id: goal.id,
    groupMemberId: goal.groupMemberId,
    isAnchor: goal.isAnchor,
    status: goal.status,
    title: goal.title,
    measurementType: goal.measurementType,
    direction: goal.direction,
    baselineValue: goal.baselineValue,
    targetValue: goal.targetValue,
    currentValue: goal.currentValue,
    unit: goal.unit,
    deadlineAt: goal.deadlineAt,
    whyContext: isOwner || goal.whyIsPublic ? goal.whyContext : null,
    whyIsPublic: goal.whyIsPublic,
    passesRemaining: goal.passesRemaining,
  };

  if (isOwner) {
    return {
      ...base,
      privateNotes: goal.privateNotes,
    };
  }

  return base;
}

const authorization = {
  createAnonymousActor,
  createActor,
  can,
  assertCan,
  filterGoalOutput,
};

export default authorization;
