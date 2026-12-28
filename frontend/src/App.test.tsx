import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuidedAdminWorkspace } from "./GuidedAdminWorkspace";
import { App } from "./App";
import { completeOidc, signIn } from "./admin";
import { apiOrigin, checkProbe } from "./api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("clears an unmatched OIDC callback without exchanging the code", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  sessionStorage.setItem("authlab.oidc.login", JSON.stringify({ state: "expected" }));
  history.replaceState(null, "", "/?state=wrong&code=unused");
  await expect(completeOidc()).rejects.toThrow("Invalid callback");
  expect(sessionStorage.getItem("authlab.oidc.login")).toBeNull();
  expect(location.search).toBe("");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("manages group members and roles by name and resets the removal confirmation", async () => {
  const session = {
    token: "s".repeat(43), sessionId: "session", expiresAt: new Date(Date.now() + 900000).toISOString(),
    user: { id: "operator", email: "access@example.invalid", duty: "ACCESS" as const },
    scope: { tenantId: "tenant", applicationId: "platform", platform: true },
  };
  let member = false;
  let assigned = false;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/members/u1")) member = init?.method === "PUT";
    if (url.endsWith("/roles/r1")) assigned = init?.method === "PUT";
    const data = url.endsWith("/groups") ? [{ id: "g1", name: "Engineering",
      groupMemberships: member ? [{ membership: { userId: "u1" } }] : [],
      groupRoles: assigned ? [{ roleId: "r1" }] : [] }]
      : url.endsWith("/group-candidates") ? [{ id: "u1", label: "Sam", active: true }]
      : url.endsWith("/roles") ? [{ id: "r1", name: "Reader" }] : {};
    return { ok: true, json: async () => ({ data }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<GuidedAdminWorkspace section="groups" session={session} onSessionExpired={vi.fn()} />);
  fireEvent.click(await screen.findByText("Use record"));
  const choose = (label: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
  choose("User ID", "u1");
  fireEvent.click(screen.getByText("Run task"));
  expect(await screen.findByText("Sam")).toBeInTheDocument();
  choose("Task", "put /groups/:groupId/roles/:roleId");
  choose("Role", "r1");
  fireEvent.click(screen.getByText("Run task"));
  expect(await screen.findByText("Reader")).toBeInTheDocument();
  choose("Task", "delete /groups/:groupId/members/:userId");
  choose("User ID", "u1");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Run task"));
  expect(await screen.findByText("No members")).toBeInTheDocument();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/groups/g1/members/u1"),
    expect.objectContaining({ method: "DELETE", headers: expect.objectContaining({ Authorization: "Bearer " + session.token }) }));
  expect(fetchMock).not.toHaveBeenCalledWith(expect.stringMatching(/\/users$/), expect.anything());
});

function mockProbes(ready = true) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: !url.endsWith("/ready") || ready,
    json: async () => ({ status: url.endsWith("/health") ? "ok" : "ready" }),
  })));
}

describe("console", () => {
  it("shows live probe results and explains operator access", async () => {
    mockProbes(false);
    render(<App />);
    expect(await screen.findByText("Operational")).toBeInTheDocument();
    expect(await screen.findByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText("Sign in to manage identity")).toBeInTheDocument();
    expect(screen.getByText(/provisioned operators with the matching duty/i)).toBeInTheDocument();
    expect(screen.getByText(/do not use this build to protect real services/i)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/health", expect.objectContaining({ credentials: "omit" }));
  });

  it("supports theme changes and requests sign-in before protected user data", () => {
    mockProbes();
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(container.querySelector(".app-shell")).toHaveAttribute("data-theme", "dark");
    fireEvent.click(screen.getByRole("button", { name: "Users" }));
    expect(screen.getByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in to AuthLab" })).toBeInTheDocument();
  });

  it("provides a shared Neon setup guide without asking for database secrets", () => {
    mockProbes();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Neon setup guide" }));
    expect(screen.getByRole("heading", { name: "Set up AuthLab with Neon" })).toBeInTheDocument();
    expect(screen.getByText(/15–256 characters/)).toBeInTheDocument();
    expect(screen.getByText(/isolated development branch/)).toBeInTheDocument();
    expect(screen.getByText("YES")).toBeInTheDocument();
    expect(screen.queryByLabelText(/database url|owner password|connection string/i)).not.toBeInTheDocument();
    expect(screen.getByText(/guidance only/i)).toBeInTheDocument();
  });

  it("filters and paginates all documented admin operations", () => {
    mockProbes();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Documentation" }));
    expect(screen.getByText("39 operations · Page 1 of 4")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("39 operations · Page 2 of 4")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search API operations"), { target: { value: "simulate" } });
    expect(screen.getByText("1 operation · Page 1 of 1")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("POST")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("/simulate")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter by duty"), { target: { value: "ACCESS" } });
    expect(screen.getByText("No operations match your search.")).toBeInTheDocument();
  });

  it("reports actual probe results and makes unchecked or unavailable features explicit", async () => {
    mockProbes(false);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Site health" }));
    expect(await screen.findByText("Operational")).toBeInTheDocument();
    expect(await screen.findByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText("Not checked")).toBeInTheDocument();
    expect(screen.getByText(/readiness does not verify migrations/i)).toBeInTheDocument();
    expect(screen.getByText(/persistent error history is not available/i)).toBeInTheDocument();
    expect(screen.getByText(/no browser errors recorded/i)).toBeInTheDocument();
  });

  it.each([false, true])("creates users without persisting the token (combined access %s)", async combined => {
    const session = {
      token: "a".repeat(43), sessionId: "11111111-1111-4111-8111-111111111111",
      expiresAt: new Date(Date.now() + 900000).toISOString(),
      user: { id: "22222222-2222-4222-8222-222222222222", email: "identity@example.invalid", duty: "IDENTITY",
        duties: combined ? ["IDENTITY", "ACCESS"] : undefined },
      scope: { tenantId: "33333333-3333-4333-8333-333333333333",
        applicationId: "44444444-4444-4444-8444-444444444444", platform: true },
    };
    let created = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/session") return { ok: true, json: async () => ({ data: session }) };
      if (["/groups", "/group-candidates", "/roles"].some(path => url.endsWith(path))) return { ok: true, json: async () => ({ data: [] }) };
      if (url.endsWith("/users") && init?.method === "POST") {
        created = true;
        return { ok: true, json: async () => ({ data: { id: "66666666-6666-4666-8666-666666666666",
          email: "new@example.invalid", disabledAt: null } }) };
      }
      if (url.endsWith("/users")) return { ok: true, json: async () => ({ data: [
        { id: "55555555-5555-4555-8555-555555555555", email: "sam@example.invalid", disabledAt: null,
          userProfile: { displayName: "Sam Example" } },
        ...(created
          ? [{ id: "66666666-6666-4666-8666-666666666666", email: "new@example.invalid", disabledAt: null }]
          : []),
      ] }) };
      return { ok: true, json: async () => ({ status: url.endsWith("/health") ? "ok" : "ready" }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Users" }));
    fireEvent.change(screen.getByLabelText("Tenant ID"), { target: { value: session.scope.tenantId } });
    fireEvent.change(screen.getByLabelText("Application ID"), { target: { value: session.scope.applicationId } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: session.user.email } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "temporary-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("sam@example.invalid")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "New User" } });
    fireEvent.click(screen.getByRole("button", { name: "Run task" }));
    expect(await screen.findByText("new@example.invalid")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/session", expect.objectContaining({
      method: "POST", credentials: "omit",
    }));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/admin/tenants/"), expect.objectContaining({
      method: "POST", body: JSON.stringify({ email: "new@example.invalid", profile: { displayName: "New User" } }),
      headers: expect.objectContaining({ Authorization: `Bearer ${session.token}` }),
    }));
    expect(localStorage.length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    if (combined) {
      expect(await screen.findByRole("button", { name: "Run task" })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/groups"), expect.anything());
    } else {
      expect(await screen.findByText(/does not provide access to this section/i)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/session", expect.objectContaining({
      method: "DELETE", body: JSON.stringify({
        tenantId: session.scope.tenantId, applicationId: session.scope.applicationId,
      }),
    }));
  });

  it("shows a clear denied state when the signed-in duty lacks the selected scope", async () => {
    const session = {
      token: "b".repeat(43), sessionId: "11111111-1111-4111-8111-111111111112",
      expiresAt: new Date(Date.now() + 900000).toISOString(),
      user: { id: "22222222-2222-4222-8222-222222222223", email: "access@example.invalid", duty: "ACCESS" },
      scope: { tenantId: "33333333-3333-4333-8333-333333333334",
        applicationId: "44444444-4444-4444-8444-444444444445", platform: false },
    };
    const fetchMock = vi.fn(async (url: string) => url === "/api/admin/session"
      ? { ok: true, json: async () => ({ data: session }) }
      : { ok: true, json: async () => ({ status: "ok" }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    fireEvent.change(screen.getByLabelText("Tenant ID"), { target: { value: session.scope.tenantId } });
    fireEvent.change(screen.getByLabelText("Application ID"), { target: { value: session.scope.applicationId } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: session.user.email } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "temporary-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/does not provide access to this section/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/groups"), expect.anything());
  });

  it("explains when a hosted sign-in receives a non-API response", async () => {
    const fetchMock = vi.fn(async (url: string) => url === "/api/admin/session"
      ? { ok: true, json: async () => { throw new SyntaxError("not JSON"); } }
      : { ok: true, json: async () => ({ status: url.endsWith("/health") ? "ok" : "ready" }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Users" }));
    fireEvent.change(screen.getByLabelText("Tenant ID"), { target: { value: "tenant-id" } });
    fireEvent.change(screen.getByLabelText("Application ID"), { target: { value: "application-id" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "operator@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "not-a-real-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/API did not return AuthLab JSON/i)).toBeInTheDocument();
    expect(screen.getByText(/VITE_API_ORIGIN/i)).toBeInTheDocument();
  });

  it("records and clears browser error categories without exposing error details", () => {
    mockProbes();
    render(<App />);
    fireEvent(window, new ErrorEvent("error", { message: "private synthetic error" }));
    fireEvent(window, new Event("unhandledrejection"));
    expect(screen.getByRole("status")).toHaveTextContent("A browser error was detected");
    fireEvent.click(screen.getByRole("button", { name: "View Site health" }));
    expect(screen.getByText("Browser or resource error")).toBeInTheDocument();
    expect(screen.getByText("Unhandled browser request or task")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("private synthetic error");
    fireEvent.click(screen.getByRole("button", { name: "Clear errors" }));
    expect(screen.getByText(/no browser errors recorded/i)).toBeInTheDocument();
  });

  it("recovers navigation after a page rendering error", () => {
    mockProbes();
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<App />);
    fireEvent(window, new Event("error"));
    const time = vi.spyOn(Date.prototype, "toLocaleTimeString").mockImplementation(() => {
      throw new Error("synthetic rendering failure");
    });
    fireEvent.click(screen.getByRole("button", { name: "Site health" }));
    expect(screen.getByText("This page could not be displayed")).toBeInTheDocument();
    time.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    fireEvent.click(screen.getByRole("button", { name: "View Site health" }));
    expect(screen.getByText("Page rendering error")).toBeInTheDocument();
  });
});

describe("public probe configuration", () => {
  it("accepts only canonical HTTPS external origins", () => {
    expect(apiOrigin(undefined)).toBe("");
    expect(apiOrigin("https://api.example.invalid")).toBe("https://api.example.invalid");
    for (const value of ["http://api.example.invalid", "https://api.example.invalid/path",
      "https://api.example.invalid/", "https://user@api.example.invalid", "not a url"]) {
      expect(() => apiOrigin(value)).toThrow(/canonical HTTPS origin/);
    }
  });

  it("does not treat an unexpected probe response as healthy", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ status: "wrong" }) })));
    await expect(checkProbe("health", "", new AbortController().signal)).resolves.toBe("unavailable");
  });

  it("sends protected operator requests to the configured HTTPS API origin without cookies", async () => {
    vi.stubEnv("VITE_API_ORIGIN", "https://api.example.invalid");
    const session = {
      token: "a".repeat(43), sessionId: "11111111-1111-4111-8111-111111111111",
      expiresAt: new Date(Date.now() + 900000).toISOString(),
      user: { id: "22222222-2222-4222-8222-222222222222", email: "operator@example.invalid", duty: "IDENTITY" },
      scope: { tenantId: "33333333-3333-4333-8333-333333333333",
        applicationId: "44444444-4444-4444-8444-444444444444", platform: true },
    };
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: session }) }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(signIn({ tenantId: session.scope.tenantId, applicationId: session.scope.applicationId,
      email: "operator@example.invalid", password: "not-a-real-password" })).resolves.toMatchObject(session);
    expect(fetchMock).toHaveBeenCalledWith("https://api.example.invalid/api/admin/session",
      expect.objectContaining({ credentials: "omit", redirect: "error" }));
  });
});
