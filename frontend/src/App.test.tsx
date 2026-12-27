import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { apiOrigin, checkProbe } from "./api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockProbes(ready = true) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: !url.endsWith("/ready") || ready,
    json: async () => ({ status: url.endsWith("/health") ? "ok" : "ready" }),
  })));
}

describe("console", () => {
  it("shows live probe results and makes unfinished authentication explicit", async () => {
    mockProbes(false);
    render(<App />);
    expect(await screen.findByText("Operational")).toBeInTheDocument();
    expect(await screen.findByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText("Secure sign-in is coming")).toBeInTheDocument();
    expect(screen.getByText(/interactive authentication is not implemented/i)).toBeInTheDocument();
    expect(screen.getByText(/do not use this build to protect real services/i)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/health", expect.objectContaining({ credentials: "omit" }));
  });

  it("supports theme changes and marks unfinished management controls", () => {
    mockProbes();
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(container.querySelector(".app-shell")).toHaveAttribute("data-theme", "dark");
    fireEvent.click(screen.getByRole("button", { name: "Users" }));
    expect(screen.getByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(screen.getByText(/console access requires secure sign-in/i)).toBeInTheDocument();
  });

  it("filters and paginates the documented existing operations", () => {
    mockProbes();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Documentation" }));
    expect(screen.getByText("9 operations · Page 1 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("9 operations · Page 2 of 2")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search API operations"), { target: { value: "simulate" } });
    expect(screen.getByText("1 operation · Page 1 of 1")).toBeInTheDocument();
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
    expect(screen.getByText(/protected persistent user error history is not available/i)).toBeInTheDocument();
    expect(screen.getByText(/no browser errors recorded/i)).toBeInTheDocument();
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
});
