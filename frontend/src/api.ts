export type ProbeState = "checking" | "available" | "unavailable";

export function apiOrigin(value: string | undefined): string {
  if (!value) return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VITE_API_ORIGIN must be a canonical HTTPS origin.");
  }
  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) {
    throw new Error("VITE_API_ORIGIN must be a canonical HTTPS origin.");
  }
  return url.origin;
}

export async function checkProbe(
  path: "health" | "ready", origin: string, signal: AbortSignal,
): Promise<ProbeState> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 8000);
  try {
    const response = await fetch(`${origin}/api/${path}`, {
      cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal,
    });
    if (!response.ok) return "unavailable";
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("status" in body)) return "unavailable";
    return body.status === (path === "health" ? "ok" : "ready") ? "available" : "unavailable";
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}
