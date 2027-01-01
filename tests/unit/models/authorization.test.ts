import { describe, expect, it } from "vitest";
import { ForbiddenError, UnauthorizedError } from "@/infra/errors";
import authorization, {
  type ActorMembership,
  type ActorUser,
  type GoalRecord,
} from "@/models/authorization";

const baseUser: ActorUser = {
  id: "user-1",
  email: "ana@example.com",
  name: "Ana",
  timezone: "America/Sao_Paulo",
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

const activeOwnerMembership: ActorMembership = {
  id: "member-owner",
  groupId: "group-1",
  role: "owner",
  status: "active",
  firstEligibleCycleNumber: 1,
};

const activeMemberMembership: ActorMembership = {
  id: "member-2",
  groupId: "group-1",
  role: "member",
  status: "active",
  firstEligibleCycleNumber: 1,
};

const preparingMembership: ActorMembership = {
  id: "member-prep",
  groupId: "group-1",
  role: "member",
  status: "preparing",
  firstEligibleCycleNumber: null,
};

const groupId = activeOwnerMembership.groupId;
const goal: GoalRecord = {
  id: "goal-1",
  groupId,
  groupMemberId: activeOwnerMembership.id,
  isAnchor: true,
  status: "active",
  title: "Correr 200 km no ano",
  measurementType: "numeric",
  direction: "increase",
  baselineValue: 0,
  targetValue: 200,
  currentValue: 40,
  unit: "km",
  deadlineAt: new Date("2026-12-31T12:00:00Z"),
  whyContext: "Motivo muito pessoal",
  whyIsPublic: false,
  privateNotes: "Anotacao secreta",
  passesRemaining: 3,
};

describe("models/authorization", () => {
  it("denies anonymous actors and throws UnauthorizedError in assertCan", () => {
    const anon = authorization.createAnonymousActor();

    expect(authorization.can(anon, "read:self")).toBe(false);
    expect(authorization.can(anon, "create:group")).toBe(false);
    expect(() => authorization.assertCan(anon, "read:self")).toThrow(
      UnauthorizedError,
    );
  });

  it("enforces single active/preparing group invariant for create:group and accept:invite", () => {
    const freeActor = authorization.createActor(baseUser, null);
    const preparingActor = authorization.createActor(
      baseUser,
      preparingMembership,
    );
    const activeActor = authorization.createActor(
      baseUser,
      activeMemberMembership,
    );

    expect(authorization.can(freeActor, "create:group")).toBe(true);
    expect(authorization.can(freeActor, "accept:invite")).toBe(true);

    expect(authorization.can(preparingActor, "create:group")).toBe(false);
    expect(authorization.can(activeActor, "accept:invite")).toBe(false);
    expect(() => authorization.assertCan(activeActor, "create:group")).toThrow(
      ForbiddenError,
    );
  });

  it("isolates preparing members from mural, group overview, and check-ins", () => {
    const preparingActor = authorization.createActor(
      baseUser,
      preparingMembership,
    );

    expect(
      authorization.can(preparingActor, "complete:onboarding", { groupId }),
    ).toBe(true);
    expect(authorization.can(preparingActor, "create:goal", { groupId })).toBe(
      true,
    );
    expect(
      authorization.can(preparingActor, "update:goal", {
        groupId,
        ownerMemberId: preparingMembership.id,
      }),
    ).toBe(true);

    expect(authorization.can(preparingActor, "read:mural", { groupId })).toBe(
      false,
    );
    expect(authorization.can(preparingActor, "read:group", { groupId })).toBe(
      false,
    );
    expect(
      authorization.can(preparingActor, "create:checkin", {
        groupId,
        cycleNumber: 1,
        cyclePhase: "open",
      }),
    ).toBe(false);
  });

  it("restricts group start and invite rotation to owner in compatible group statuses", () => {
    const owner = authorization.createActor(baseUser, activeOwnerMembership);
    const member = authorization.createActor(baseUser, activeMemberMembership);

    expect(
      authorization.can(owner, "start:group", {
        groupId,
        groupStatus: "draft",
      }),
    ).toBe(true);
    expect(
      authorization.can(owner, "start:group", {
        groupId,
        groupStatus: "active",
      }),
    ).toBe(false);
    expect(
      authorization.can(member, "start:group", {
        groupId,
        groupStatus: "draft",
      }),
    ).toBe(false);

    expect(
      authorization.can(owner, "rotate:invite_code", {
        groupId,
        groupStatus: "active",
      }),
    ).toBe(true);
    expect(
      authorization.can(owner, "rotate:invite_code", {
        groupId,
        groupStatus: "completed",
      }),
    ).toBe(false);
    expect(
      authorization.can(member, "rotate:invite_code", {
        groupId,
        groupStatus: "active",
      }),
    ).toBe(false);
  });

  it("enforces BeReal lock and selective stuck+help exception on peer check-ins", () => {
    const viewer = authorization.createActor(baseUser, activeMemberMembership);

    expect(
      authorization.can(viewer, "read:peer_entry", {
        groupId,
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: false,
        entryStatus: "on_track",
        entryRequestedHelp: false,
      }),
    ).toBe(false);

    expect(
      authorization.can(viewer, "read:peer_entry", {
        groupId,
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: false,
        entryStatus: "stuck",
        entryRequestedHelp: true,
      }),
    ).toBe(true);

    expect(
      authorization.can(viewer, "read:peer_entry", {
        groupId,
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: true,
        entryStatus: "on_track",
        entryRequestedHelp: false,
      }),
    ).toBe(true);

    expect(
      authorization.can(viewer, "read:peer_entry", {
        groupId,
        ownerMemberId: "member-owner",
        cyclePhase: "closed",
        viewerSubmittedCheckIn: false,
        entryStatus: "on_track",
        entryRequestedHelp: false,
      }),
    ).toBe(true);
  });

  it("enforces temporal seal on Future-Me letter and open/grace editing on check-ins", () => {
    const owner = authorization.createActor(baseUser, activeOwnerMembership);
    const endsAt = new Date("2026-12-31T12:00:00Z");

    expect(
      authorization.can(owner, "read:letter", {
        groupId,
        ownerMemberId: activeOwnerMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2026-12-31T11:59:59Z"),
      }),
    ).toBe(false);

    expect(
      authorization.can(owner, "read:letter", {
        groupId,
        ownerMemberId: activeOwnerMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2026-12-31T12:00:00Z"),
      }),
    ).toBe(true);

    expect(
      authorization.can(owner, "read:letter", {
        groupId,
        ownerMemberId: activeMemberMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2027-01-01T00:00:00Z"),
      }),
    ).toBe(false);

    expect(
      authorization.can(owner, "edit:checkin", {
        groupId,
        cycleNumber: 1,
        ownerMemberId: activeOwnerMembership.id,
        cyclePhase: "grace",
      }),
    ).toBe(true);

    expect(
      authorization.can(owner, "edit:checkin", {
        groupId,
        cycleNumber: 1,
        ownerMemberId: activeOwnerMembership.id,
        cyclePhase: "closed",
      }),
    ).toBe(false);
  });

  it("strips private_notes and private why_context for non-owners in filterGoalOutput", () => {
    const owner = authorization.createActor(baseUser, activeOwnerMembership);
    const peer = authorization.createActor(baseUser, activeMemberMembership);

    const ownerView = authorization.filterGoalOutput(owner, goal);
    expect("privateNotes" in ownerView).toBe(true);
    expect(ownerView).toMatchObject({
      whyContext: goal.whyContext,
      privateNotes: goal.privateNotes,
      currentValue: 40,
    });

    const closed = {
      cyclePhase: "closed" as const,
      viewerSubmittedCheckIn: false,
    };
    const peerView = authorization.filterGoalOutput(peer, goal, closed);
    expect("privateNotes" in peerView).toBe(false);
    expect(peerView).toMatchObject({ whyContext: null, currentValue: 40 });

    const publicWhyPeerView = authorization.filterGoalOutput(
      peer,
      {
        ...goal,
        whyIsPublic: true,
      },
      closed,
    );
    expect("privateNotes" in publicWhyPeerView).toBe(false);
    expect(publicWhyPeerView).toMatchObject({ whyContext: goal.whyContext });
  });

  it("denies incomplete and cross-group access even at runtime", () => {
    const actor = authorization.createActor(baseUser, activeOwnerMembership);
    const cycle = { groupId, cycleNumber: 1, cyclePhase: "open" as const };
    const peer = {
      ownerMemberId: "peer",
      cyclePhase: "closed" as const,
      viewerSubmittedCheckIn: false,
    };
    // @ts-expect-error Guard against missing group IDs from untyped callers.
    expect(authorization.can(actor, "read:peer_checkin", peer)).toBe(false);
    expect(
      // @ts-expect-error A cycle without its phase must be rejected at runtime too.
      authorization.can(actor, "create:checkin", { groupId, cycleNumber: 1 }),
    ).toBe(false);
    expect(
      authorization.can(actor, "read:peer_checkin", {
        ...peer,
        groupId: "other",
      }),
    ).toBe(false);
    expect(
      authorization.can(actor, "start:group", {
        groupId: "other",
        groupStatus: "draft",
      }),
    ).toBe(false);
    expect(
      authorization.can(actor, "create:checkin", {
        ...cycle,
        groupId: "other",
      }),
    ).toBe(false);
    expect(authorization.can(actor, "create:checkin", cycle)).toBe(true);
    const late = authorization.createActor(baseUser, {
      ...activeMemberMembership,
      firstEligibleCycleNumber: 2,
    });
    expect(authorization.can(late, "create:checkin", cycle)).toBe(false);
    expect(
      authorization.can(late, "create:checkin", { ...cycle, cycleNumber: 2 }),
    ).toBe(true);
  });

  it("limits a help request to its entry during grace", () => {
    const actor = authorization.createActor(baseUser, activeMemberMembership);
    const peer = {
      groupId,
      ownerMemberId: goal.groupMemberId,
      cyclePhase: "grace" as const,
      viewerSubmittedCheckIn: false,
    };
    const help = {
      ...peer,
      entryStatus: "stuck" as const,
      entryRequestedHelp: true,
    };
    expect(authorization.can(actor, "read:peer_entry", help)).toBe(true);
    expect(authorization.can(actor, "read:peer_checkin", help)).toBe(false);
    expect(
      authorization.can(actor, "read:peer_entry", {
        ...help,
        entryRequestedHelp: false,
      }),
    ).toBe(false);
    expect(
      authorization.can(actor, "read:peer_entry", {
        ...help,
        groupId: "other",
      }),
    ).toBe(false);
    expect(
      authorization.can(actor, "read:peer_entry", {
        ...help,
        cyclePhase: "scheduled",
      }),
    ).toBe(false);
  });

  it("rejects anonymous, inactive and unrelated viewers before projecting goals", () => {
    expect(() =>
      authorization.filterGoalOutput(
        authorization.createAnonymousActor(),
        goal,
      ),
    ).toThrow(UnauthorizedError);
    for (const membership of [
      preparingMembership,
      { ...activeMemberMembership, groupId: "other" },
      { ...activeMemberMembership, status: "left" as const },
      { ...activeMemberMembership, status: "archived" as const },
    ]) {
      expect(() =>
        authorization.filterGoalOutput(
          authorization.createActor(baseUser, membership),
          goal,
        ),
      ).toThrow(ForbiddenError);
    }
    const preparing = authorization.createActor(baseUser, preparingMembership);
    expect(
      authorization.filterGoalOutput(preparing, {
        ...goal,
        groupMemberId: preparingMembership.id,
      }),
    ).toHaveProperty("privateNotes");
  });

  it("veils progress until submission or close and defaults to minimal fields", () => {
    const peer = authorization.createActor(baseUser, activeMemberMembership);
    const veiled = {
      id: goal.id,
      groupMemberId: goal.groupMemberId,
      isAnchor: true,
      title: goal.title,
    };
    expect(authorization.filterGoalOutput(peer, goal)).toEqual(veiled);
    for (const cyclePhase of ["open", "grace"] as const) {
      expect(
        authorization.filterGoalOutput(peer, goal, {
          cyclePhase,
          viewerSubmittedCheckIn: false,
        }),
      ).toEqual(veiled);
      expect(
        authorization.filterGoalOutput(peer, goal, {
          cyclePhase,
          viewerSubmittedCheckIn: true,
        }),
      ).toHaveProperty("currentValue", 40);
    }
  });
});
