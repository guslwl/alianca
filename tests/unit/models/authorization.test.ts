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

    expect(authorization.can(preparingActor, "complete:onboarding")).toBe(true);
    expect(authorization.can(preparingActor, "create:goal")).toBe(true);
    expect(
      authorization.can(preparingActor, "update:goal", {
        ownerMemberId: preparingMembership.id,
      }),
    ).toBe(true);

    expect(authorization.can(preparingActor, "read:mural")).toBe(false);
    expect(authorization.can(preparingActor, "read:group")).toBe(false);
    expect(
      authorization.can(preparingActor, "create:checkin", {
        cyclePhase: "open",
      }),
    ).toBe(false);
  });

  it("restricts group start and invite rotation to owner in compatible group statuses", () => {
    const owner = authorization.createActor(baseUser, activeOwnerMembership);
    const member = authorization.createActor(baseUser, activeMemberMembership);

    expect(
      authorization.can(owner, "start:group", { groupStatus: "draft" }),
    ).toBe(true);
    expect(
      authorization.can(owner, "start:group", { groupStatus: "active" }),
    ).toBe(false);
    expect(
      authorization.can(member, "start:group", { groupStatus: "draft" }),
    ).toBe(false);

    expect(
      authorization.can(owner, "rotate:invite_code", { groupStatus: "active" }),
    ).toBe(true);
    expect(
      authorization.can(owner, "rotate:invite_code", {
        groupStatus: "completed",
      }),
    ).toBe(false);
    expect(
      authorization.can(member, "rotate:invite_code", {
        groupStatus: "active",
      }),
    ).toBe(false);
  });

  it("enforces BeReal lock and selective stuck+help exception on peer check-ins", () => {
    const viewer = authorization.createActor(baseUser, activeMemberMembership);

    expect(
      authorization.can(viewer, "read:peer_checkin", {
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: false,
        entryStatus: "on_track",
        entryRequestedHelp: false,
      }),
    ).toBe(false);

    expect(
      authorization.can(viewer, "read:peer_checkin", {
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: false,
        entryStatus: "stuck",
        entryRequestedHelp: true,
      }),
    ).toBe(true);

    expect(
      authorization.can(viewer, "read:peer_checkin", {
        ownerMemberId: "member-owner",
        cyclePhase: "open",
        viewerSubmittedCheckIn: true,
        entryStatus: "on_track",
        entryRequestedHelp: false,
      }),
    ).toBe(true);

    expect(
      authorization.can(viewer, "read:peer_checkin", {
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
        ownerMemberId: activeOwnerMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2026-12-31T11:59:59Z"),
      }),
    ).toBe(false);

    expect(
      authorization.can(owner, "read:letter", {
        ownerMemberId: activeOwnerMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2026-12-31T12:00:00Z"),
      }),
    ).toBe(true);

    expect(
      authorization.can(owner, "read:letter", {
        ownerMemberId: activeMemberMembership.id,
        groupEndsAt: endsAt,
        now: new Date("2027-01-01T00:00:00Z"),
      }),
    ).toBe(false);

    expect(
      authorization.can(owner, "edit:checkin", {
        ownerMemberId: activeOwnerMembership.id,
        cyclePhase: "grace",
      }),
    ).toBe(true);

    expect(
      authorization.can(owner, "edit:checkin", {
        ownerMemberId: activeOwnerMembership.id,
        cyclePhase: "closed",
      }),
    ).toBe(false);
  });

  it("strips private_notes and private why_context for non-owners in filterGoalOutput", () => {
    const owner = authorization.createActor(baseUser, activeOwnerMembership);
    const peer = authorization.createActor(baseUser, activeMemberMembership);

    const goal: GoalRecord = {
      id: "goal-1",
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

    const ownerView = authorization.filterGoalOutput(owner, goal);
    expect("privateNotes" in ownerView).toBe(true);
    expect(ownerView.whyContext).toBe("Motivo muito pessoal");

    const peerView = authorization.filterGoalOutput(peer, goal);
    expect("privateNotes" in peerView).toBe(false);
    expect(peerView.whyContext).toBeNull();

    const publicWhyPeerView = authorization.filterGoalOutput(peer, {
      ...goal,
      whyIsPublic: true,
    });
    expect("privateNotes" in publicWhyPeerView).toBe(false);
    expect(publicWhyPeerView.whyContext).toBe("Motivo muito pessoal");
  });
});
