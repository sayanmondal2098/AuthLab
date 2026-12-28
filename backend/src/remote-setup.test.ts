import { describe, expect, it } from "vitest";
import { neonDirectUrl, runtimeConnection } from "../../database/remote-setup.js";

describe("remote development setup", () => {
  it("accepts only direct Neon database connections with TLS and credentials", () => {
    const direct = "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require";
    expect(neonDirectUrl(direct).hostname).toBe("ep-example.neon.tech");
    for (const invalid of [
      "postgresql://owner:synthetic@ep-example-pooler.neon.tech/dev?sslmode=require",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=disable",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&sslmode=disable",
      "postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require&ssl=false",
      "postgresql://owner:synthetic@example.invalid/dev?sslmode=require",
      "postgresql://owner@ep-example.neon.tech/dev?sslmode=require",
      "postgresql://owner:synthetic@ep-example.neon.tech/?sslmode=require",
      "not a connection",
    ]) expect(() => neonDirectUrl(invalid)).toThrow();
  });

  it("replaces owner credentials with generated runtime credentials", () => {
    const owner = neonDirectUrl("postgresql://owner:synthetic@ep-example.neon.tech/dev?sslmode=require");
    const runtime = new URL(runtimeConnection(owner, "authlab_run_0123456789abcdef", "a".repeat(64)));
    expect(runtime.username).toBe("authlab_run_0123456789abcdef");
    expect(runtime.password).toBe("a".repeat(64));
    expect(runtime.hostname).toBe(owner.hostname);
    expect(runtime.pathname).toBe(owner.pathname);
    expect(runtime.searchParams.get("sslmode")).toBe("verify-full");
    expect(() => runtimeConnection(owner, "owner", "weak")).toThrow();
  });
});
