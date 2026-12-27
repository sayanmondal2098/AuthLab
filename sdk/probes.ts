/** Public probes only. No browser credentials are sent. */
export async function probe(origin: string, name: "health" | "ready") {
  const response = await fetch(new URL("/api/" + name, origin), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (response.status === 200 && body.status === (name === "health" ? "ok" : "ready")) {
    return true;
  }
  if (name === "ready" && response.status === 503 && body.status === "unavailable") {
    return false;
  }
  throw new Error("Unexpected probe response");
}
