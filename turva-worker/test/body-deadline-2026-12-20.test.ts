import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// A request body that starts and then stalls must not hold the Worker open until the platform's own timeout: the body read of the
// POST endpoints has a wall-clock deadline of 5 s (VULN-FINDINGS F-012 residual, 2026-12-20). The stalled sender gets the existing
// "unreadable" answer, 400, and a normal body is read as before.

const limiter = { async limit() { return { success: true }; } };
const env = { PARITY_LIMITER: limiter };
// The sender writes a few bytes and then neither sends more nor closes the stream.
const stalled = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"parts"')); } });
const call = (path: string, body: BodyInit, type: string): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, { method: "POST", headers: { "content-type": type }, body, duplex: "half" } as RequestInit), env as never, {} as never);
// Resolves with "hung" when the call has not answered after 20 s, so a Worker without the deadline fails here instead of
// stalling the run. The bounds are wide because ship runs the worker tests in parallel with other suites under load.
const within = (p: Promise<Response>) => Promise.race([p, new Promise<"hung">((r) => setTimeout(() => r("hung"), 20000).unref())]);

test("a stalled body on /v1/message:send answers 400 unreadable within the deadline plus margin", async () => {
  const t0 = Date.now();
  const res = await within(call("/v1/message:send", stalled(), "application/json"));
  const ms = Date.now() - t0;
  if (res === "hung") return assert.fail("the read held the request open past 20 s");
  assert.equal(res.status, 400);
  assert.match(await res.text(), /could not be read/);
  assert.ok(ms >= 4500 && ms < 15000, "answered after " + ms + " ms");
});

test("a stalled body on /markdown-parity-check answers 400 request_unreadable within the deadline plus margin", async () => {
  const t0 = Date.now();
  const res = await within(call("/markdown-parity-check", stalled(), "application/json"));
  const ms = Date.now() - t0;
  if (res === "hung") return assert.fail("the read held the request open past 20 s");
  assert.equal(res.status, 400);
  assert.match(await res.text(), /request_unreadable|could not be read/);
  assert.ok(ms < 15000, "answered after " + ms + " ms");
});

test("a normal body is still read at once: invalid JSON is -32700, an oversized body is 413", async () => {
  const t0 = Date.now();
  const bad = await call("/v1/message:send", "{", "application/json");
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /-32700/);
  const big = await call("/v1/message:send", "x".repeat(20000), "application/json");
  assert.equal(big.status, 413);
  assert.ok(Date.now() - t0 < 2000);
});
