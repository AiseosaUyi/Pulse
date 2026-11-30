import { describe, expect, it } from "vitest";
import {
  columnFor,
  commentRecipients,
  decideMove,
  isApproverFor,
  parseMentions,
} from "@/lib/tasks/workflow";

describe("decideMove", () => {
  it("does nothing when dropped on the same column", () => {
    expect(decideMove({ from: "todo", to: "todo", needsApproval: false, isApprover: false })).toEqual({ kind: "noop" });
  });

  it("moves between open columns and asks approvers when it reaches review", () => {
    expect(decideMove({ from: "todo", to: "in_progress", needsApproval: false, isApprover: false })).toEqual({
      kind: "set",
      workStatus: "in_progress",
      notifyApprovers: false,
    });
    expect(decideMove({ from: "in_progress", to: "in_review", needsApproval: false, isApprover: false })).toEqual({
      kind: "set",
      workStatus: "in_review",
      notifyApprovers: true,
    });
  });

  it("completes straight away when no approval is needed", () => {
    expect(decideMove({ from: "in_progress", to: "done", needsApproval: false, isApprover: false })).toEqual({
      kind: "complete",
      approvedByMover: false,
    });
  });

  it("sends work that needs approval to review instead of done", () => {
    expect(decideMove({ from: "in_progress", to: "done", needsApproval: true, isApprover: false })).toEqual({
      kind: "set",
      workStatus: "in_review",
      notifyApprovers: true,
    });
    // already waiting: nothing to do
    expect(decideMove({ from: "in_review", to: "done", needsApproval: true, isApprover: false })).toEqual({ kind: "noop" });
  });

  it("lets an approver complete and records the approval", () => {
    expect(decideMove({ from: "in_review", to: "done", needsApproval: true, isApprover: true })).toEqual({
      kind: "complete",
      approvedByMover: true,
    });
  });

  it("only lets approvers send work back for changes", () => {
    expect(decideMove({ from: "in_review", to: "changes_requested", needsApproval: true, isApprover: false }).kind).toBe("error");
    expect(decideMove({ from: "in_review", to: "changes_requested", needsApproval: true, isApprover: true })).toEqual({
      kind: "set",
      workStatus: "changes_requested",
      notifyApprovers: false,
    });
  });

  it("reopens done work into the chosen column", () => {
    expect(decideMove({ from: "done", to: "in_progress", needsApproval: false, isApprover: false })).toEqual({
      kind: "reopen",
      workStatus: "in_progress",
    });
  });
});

describe("columnFor", () => {
  it("places occurrences on the board", () => {
    expect(columnFor({ status: "done", workStatus: "in_review" })).toBe("done");
    expect(columnFor({ status: "pending", workStatus: "blocked" })).toBe("blocked");
    expect(columnFor({ status: "missed", workStatus: undefined })).toBe("todo");
    expect(columnFor({ status: "excused", workStatus: "todo" })).toBeNull();
  });
});

describe("parseMentions", () => {
  const people = [
    { id: "a", name: "Ada Obi" },
    { id: "b", name: "Ada" },
    { id: "s", name: "Soso" },
    { id: "k", name: "Kemi Bello" },
  ];

  it("matches full names before first names", () => {
    expect(parseMentions("@Ada Obi can you check this?", people)).toContain("a");
  });

  it("matches first names, case-insensitive", () => {
    expect(parseMentions("thanks @soso and @kemi", people).sort()).toEqual(["k", "s"]);
  });

  it("ignores email addresses", () => {
    expect(parseMentions("send it to soso@studyassist.com", people)).toEqual([]);
  });

  it("does not match a name inside a longer word", () => {
    expect(parseMentions("@Sosomething", people)).toEqual([]);
  });
});

describe("commentRecipients", () => {
  it("sends mentions separately and never emails the author", () => {
    const r = commentRecipients({
      authorPersonId: "author",
      ownerPersonId: "owner",
      creatorPersonId: "author",
      watcherPersonIds: ["w1", "owner"],
      mentionPersonIds: ["w1", "author"],
    });
    expect(r.mention).toEqual(["w1"]);
    expect(r.comment.sort()).toEqual(["owner"]);
  });
});

describe("isApproverFor", () => {
  it("falls back to owners and admins when no approvers are set", () => {
    expect(isApproverFor({ approverPersonIds: [], userPersonIds: ["x"], role: "admin" })).toBe(true);
    expect(isApproverFor({ approverPersonIds: [], userPersonIds: ["x"], role: "member" })).toBe(false);
  });

  it("uses the approver list when set, whatever the role", () => {
    expect(isApproverFor({ approverPersonIds: ["soso"], userPersonIds: ["soso"], role: "member" })).toBe(true);
    expect(isApproverFor({ approverPersonIds: ["soso"], userPersonIds: ["x"], role: "owner" })).toBe(false);
  });
});
