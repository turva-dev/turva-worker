import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// V6 of the Antigravity security audit of 2026-12-02 (Tek-944): the Worker's own www redirect
// for a brief address must not be cached or indexed, because a brief address can carry its
// access token. Live, a Cloudflare zone rule answers the first www hop before the Worker
// (Tek-526 decision 10), so this pins only the Worker's own branch.

const env = validatorEnv();

test("Tek-944 V6: www /brief/<id> redirect carries private, no-store and noindex", async () => {
  const res = await worker.fetch(new Request("https://www.turva.dev/brief/abcdefgh12345678?x=1", { method: "GET" }), env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://turva.dev/brief/abcdefgh12345678?x=1");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("Tek-944 V6: a www redirect outside /brief/ keeps its earlier headers", async () => {
  const res = await worker.fetch(new Request("https://www.turva.dev/services", { method: "GET" }), env);
  assert.equal(res.status, 301);
  assert.notEqual(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-robots-tag"), null);
});
