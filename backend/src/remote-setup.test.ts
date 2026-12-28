import { describe, expect, it, vi } from "vitest";
import { chooseSetupMode, confirmRemoteSetup, ensureSameDatabase, neonDirectUrl, neonUrlFromEnv, reconnectExistingSetup, runtimeConnection } from "../../database/remote-setup.js";

describe("remote development setup", () => {
  it("offers empty-schema and preserve-existing-data setup choices", async () => {
    expect(await chooseSetupMode(async () => "1")).toBe("empty");
    expect(await chooseSetupMode(async () => "2")).toBe("preserve");
    expect(await chooseSetupMode(async () => "3")).toBe("reconnect");
    expect(await chooseSetupMode(async () => "")).toBe("empty");
    const ask = vi.fn().mockResolvedValueOnce("4").mockResolvedValueOnce("3");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await chooseSetupMode(ask)).toBe("reconnect");
      expect(ask).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledWith("Enter 1, 2, or 3.");
    } finally { log.mockRestore(); }
  });

  it("only approves explicit yes and retries unrecognized confirmation input", async () => {
    for (const answer of ["yes", "Y", "  Yes  "]) {
      expect(await confirmRemoteSetup(async () => answer)).toBe(true);
    }
    for (const answer of ["no", "N", ""]) {
      expect(await confirmRemoteSetup(async () => answer)).toBe(false);
    }
    const ask = vi.fn().mockResolvedValueOnce("IDENTIFY").mockResolvedValueOnce("no");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await confirmRemoteSetup(ask)).toBe(false);
      expect(ask).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledWith("Please enter yes or no.");
    } finally { log.mockRestore(); }
  });

  it("accepts direct and pooled Neon URLs, using direct TLS and opportunistic channel binding", () => {
    const direct = "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require";
    expect(neonDirectUrl(direct).hostname).toBe("ep-example.neon.tech");
    const pooled = neonDirectUrl("postgresql://owner:synthetic@ep-example-pooler.neon.tech/dev?sslmode=require&channel_binding=require");
    expect(pooled.hostname).toBe("ep-example.neon.tech");
    expect(pooled.searchParams.get("sslmode")).toBe("verify-full");
    expect(pooled.searchParams.get("channel_binding")).toBe("prefer");
    for (const invalid of [
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=disable",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&sslmode=disable",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&ssl=false",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&host=example.invalid",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&channel_binding=disable",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&channel_binding=prefer&channel_binding=require",
      "postgresql://owner:synthetic@example.invalid/dev?sslmode=require",
      "postgresql://owner@ep-example.neon.tech/dev?sslmode=require",
      "postgresql://owner:synthetic@ep-example.neon.tech/?sslmode=require",
      "not a connection",
    ]) expect(() => neonDirectUrl(invalid)).toThrow();
  });

  it("reads DATABASE_URL from dotenv and refuses a different saved target", () => {
    const owner = neonUrlFromEnv('DATABASE_URL="postgresql://owner:synthetic@ep-example-pooler.neon.tech/dev?sslmode=require"\n');
    const saved = neonDirectUrl("postgresql://runtime:synthetic@ep-example.neon.tech/dev?sslmode=require");
    expect(() => ensureSameDatabase(owner, saved)).not.toThrow();
    expect(() => neonUrlFromEnv("OTHER=value")).toThrow(/DATABASE_URL/);
    for (const target of [
      "postgresql://runtime:synthetic@ep-other.neon.tech/dev?sslmode=require",
      "postgresql://runtime:synthetic@ep-example.neon.tech/other?sslmode=require",
      "postgresql://runtime:synthetic@ep-example.neon.tech:5433/dev?sslmode=require",
    ]) expect(() => ensureSameDatabase(owner, neonDirectUrl(target))).toThrow(/different database/);
  });

  it("replaces owner credentials with generated runtime credentials", () => {
    const owner = neonDirectUrl("postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require");
    const runtime = new URL(runtimeConnection(owner, "authlab_run_0123456789abcdef", "a".repeat(64)));
    expect(runtime.username).toBe("authlab_run_0123456789abcdef");
    expect(runtime.password).toBe("a".repeat(64));
    expect(runtime.hostname).toBe(owner.hostname);
    expect(runtime.pathname).toBe(owner.pathname);
    expect(runtime.searchParams.get("sslmode")).toBe("verify-full");
    expect(runtime.searchParams.get("channel_binding")).toBe("prefer");
    expect(() => runtimeConnection(owner, "owner", "weak")).toThrow();
  });
});
