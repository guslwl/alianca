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

export type AuthorizationFeature =
  | "read:self"
  | "update:self"
  | "create:group"
  | "accept:invite"
  | "complete:onboarding"
  | "start:group"
  | "rotate:invite_code"
  | "read:group"
  | "leave:group"
  | "read:mural"
  | "create:checkin"
  | "edit:checkin"
  | "read:peer_checkin"
  | "create:goal"
  | "update:goal"
  | "read:goal_private_notes"
  | "read:letter"
  | "edit:hope_note";

export interface AuthorizationResource {
  groupId?: string;
  groupStatus?: GroupStatus;
  groupEndsAt?: Date;
  ownerMemberId?: string;
  cyclePhase?: CyclePhase;
  viewerSubmittedCheckIn?: boolean;
  entryStatus?: CheckInEntryStatus;
  entryRequestedHelp?: boolean;
  now?: Date;
}

export interface GoalRecord {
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

function isSameGroup(
  membership: ActorMembership,
  resource?: AuthorizationResource,
): boolean {
  if (!resource?.groupId) {
    return true;
  }
  return membership.groupId === resource.groupId;
}

function isOwnMemberResource(
  membership: ActorMembership,
  resource?: AuthorizationResource,
): boolean {
  return (
    Boolean(resource?.ownerMemberId) &&
    resource?.ownerMemberId === membership.id
  );
}

export function can(
  actor: Actor,
  feature: AuthorizationFeature,
  resource?: AuthorizationResource,
): boolean {
  if (!actor.user) {
    return false;
  }

  const membership = actor.membership;

  switch (feature) {
    case "read:self":
    case "update:self":
      return true;

    case "create:group":
    case "accept:invite":
      return !hasCurrentMembership(membership);

    case "complete:onboarding":
      return (
        membership !== null &&
        membership.status === "preparing" &&
        isSameGroup(membership, resource)
      );

    case "start:group":
      return (
        hasCurrentMembership(membership) &&
        membership!.role === "owner" &&
        isSameGroup(membership!, resource) &&
        resource?.groupStatus === "draft"
      );

    case "rotate:invite_code":
      return (
        hasCurrentMembership(membership) &&
        membership!.role === "owner" &&
        isSameGroup(membership!, resource) &&
        (resource?.groupStatus === "draft" ||
          resource?.groupStatus === "active")
      );

    case "leave:group":
      return (
        hasCurrentMembership(membership) && isSameGroup(membership!, resource)
      );

    case "read:group":
    case "read:mural":
      return (
        membership !== null &&
        membership.status === "active" &&
        isSameGroup(membership, resource)
      );

    case "create:goal":
      return (
        hasCurrentMembership(membership) && isSameGroup(membership!, resource)
      );

    case "create:checkin":
      return (
        membership !== null &&
        membership.status === "active" &&
        isSameGroup(membership, resource) &&
        (resource?.cyclePhase === undefined ||
          resource.cyclePhase === "open" ||
          resource.cyclePhase === "grace")
      );

    case "edit:checkin":
      return (
        membership !== null &&
        membership.status === "active" &&
        isSameGroup(membership, resource) &&
        isOwnMemberResource(membership, resource) &&
        (resource?.cyclePhase === "open" || resource?.cyclePhase === "grace")
      );

    case "read:peer_checkin": {
      if (
        membership === null ||
        membership.status !== "active" ||
        !isSameGroup(membership, resource)
      ) {
        return false;
      }

      if (isOwnMemberResource(membership, resource)) {
        return true;
      }

      if (resource?.cyclePhase === "closed") {
        return true;
      }

      if (resource?.viewerSubmittedCheckIn === true) {
        return true;
      }

      return (
        resource?.entryStatus === "stuck" &&
        resource?.entryRequestedHelp === true
      );
    }

    case "update:goal":
    case "read:goal_private_notes":
    case "edit:hope_note":
      return (
        hasCurrentMembership(membership) &&
        isSameGroup(membership!, resource) &&
        isOwnMemberResource(membership!, resource)
      );

    case "read:letter": {
      if (
        membership === null ||
        !isSameGroup(membership, resource) ||
        !isOwnMemberResource(membership, resource) ||
        !resource?.groupEndsAt
      ) {
        return false;
      }

      const now = resource.now ?? new Date();
      return now.getTime() >= resource.groupEndsAt.getTime();
    }
  }
}

export function assertCan(
  actor: Actor,
  feature: AuthorizationFeature,
  resource?: AuthorizationResource,
): void {
  if (!actor.user) {
    throw new UnauthorizedError();
  }

  if (!can(actor, feature, resource)) {
    throw new ForbiddenError();
  }
}

export function filterGoalOutput(
  actor: Actor,
  goal: GoalRecord,
): OwnerGoalDTO | PublicGoalDTO {
  const isOwner = can(actor, "read:goal_private_notes", {
    ownerMemberId: goal.groupMemberId,
  });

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
