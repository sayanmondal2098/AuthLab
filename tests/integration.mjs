import assert from "node:assert/strict";
import test from "node:test";

const webPort = Number(process.env.TEST_WEB_PORT ?? 5173);
const apiPort = Number(process.env.TEST_API_PORT ?? 3001);

test("landing page is served locally", async () => {
  const response = await fetch(`http://127.0.0.1:${webPort}/`, { redirect: "error" });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /id="root"/);
});

for (const port of [apiPort, webPort]) {
  for (const [path, status] of [["health", "ok"], ["ready", "ready"]]) {
    test(`GET /api/${path} on port ${port}`, async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
        redirect: "error", signal: AbortSignal.timeout(10000),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status });
      assert.ok(response.headers.get("x-request-id"));
    });
  }
}
