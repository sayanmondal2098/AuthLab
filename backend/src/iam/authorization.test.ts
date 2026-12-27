import { describe, expect, it } from "vitest";
import { decide, expand } from "./authorization.js";

const code = "document.read";
const codes = new Set([code]);
const subject = { userId: "alex", groups: [], locale: "en" };

describe("authorization engine", () => {
  it("requires an exact resource and action even with an allow rule", () => {
    expect(decide(new Set(), [{ code, effect: "ALLOW", conditions: {} }], subject, code, {})).toBe(false);
    expect(decide(codes, [], subject, "document.write", {})).toBe(false);
    expect(decide(codes, [], subject, "document.read", {})).toBe(true);
  });
  it("narrows grants by ownership and lets explicit denial win in either order", () => {
    const allow = { code, effect: "ALLOW" as const, conditions: { owner: true } };
    const deny = { code, effect: "DENY" as const, conditions: { classification: "private" } };
    const resource = { ownerId: "alex", classification: "private" };
    expect(decide(codes, [allow], subject, code, resource)).toBe(true);
    expect(decide(codes, [allow], subject, code, { ownerId: "bob" })).toBe(false);
    expect(decide(codes, [allow, deny], subject, code, resource)).toBe(false);
    expect(decide(codes, [deny, allow], subject, code, resource)).toBe(false);
  });
  it("fails closed on missing or malformed deny attributes", () => {
    for (const conditions of [{ owner: false }, { typo: "bad" }, { classification: "private" }]) {
      expect(decide(codes, [{ code, effect: "DENY", conditions }], subject, code, {})).toBe(false);
    }
  });
  it("walks nested roles once and rejects conflicting inherited duties", () => {
    const roles = ["a", "b", "c"].map(id => ({ id, conflictSet: null, codes: [id] }));
    const edges = [{ parentId: "a", childId: "b" }, { parentId: "b", childId: "c" }];
    expect(expand(["a", "b"], roles, edges).codes).toEqual(new Set(["a", "b", "c"]));
    expect(expand(["a"], roles.map(r => ({ ...r, conflictSet: "payments" })), edges))
      .toEqual({ codes: new Set(), conflict: true });
  });
});
