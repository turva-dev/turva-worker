import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { rateLimitKey } from "../src/worker.ts";

// P1 of the outside repo read of 2026-12-01: the three limiter keys (the site-wide limiter, the
// validator's "val:" and the parity check's "parity:") count an IPv6 client by its /64 prefix, like
// turva-mcp does (turva-mcp/test/ratelimit.test.ts). Before the helper each key was the raw header
// value, so one client holding a /64 owned 2^64 separate buckets.

test("P1: two addresses of one /64 share a key, two /64s do not", () => {
  const a = rateLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
  const b = rateLimitKey("2001:db8:1:2:1111:2222:3333:4444");
  const c = rateLimitKey("2001:db8:1:3:aaaa:bbbb:cccc:dddd");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a, "2001:db8:1:2::/64");
});

test("P1: compressed and expanded spellings of one /64 give one key, case and zone ignored", () => {
  assert.equal(rateLimitKey("2001:DB8::1"), rateLimitKey("2001:0db8:0:0:0:0:0:2"));
  assert.equal(rateLimitKey("fe80::1%eth0"), rateLimitKey("fe80::2"));
});

test("P1: IPv4 is kept and an IPv4-mapped IPv6 address counts as that IPv4 address", () => {
  assert.equal(rateLimitKey("203.0.113.9"), "203.0.113.9");
  assert.equal(rateLimitKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(rateLimitKey("::ffff:cb00:7109"), "203.0.113.9");
});

test("P1: a missing, empty or unparseable header falls back without throwing", () => {
  assert.equal(rateLimitKey(null), "no-ip");
  assert.equal(rateLimitKey("  "), "no-ip");
  assert.equal(rateLimitKey("not-an-ip"), "not-an-ip");
  assert.equal(rateLimitKey("1:2:3:4:5:6:7:8:9"), "1:2:3:4:5:6:7:8:9");
});

const ipv6A = "2001:db8:7:7:1111:2222:3333:4444";
const ipv6B = "2001:db8:7:7:aaaa:bbbb:cccc:dddd";

test("P1: the site-wide limiter keys two addresses of one /64 identically", async () => {
  const keys: string[] = [];
  const env = { RATE_LIMITER: { limit: async (o: { key: string }) => { keys.push(o.key); return { success: true }; } } };
  for (const ip of [ipv6A, ipv6B]) await worker.fetch(new Request("https://turva.dev/robots.txt", { headers: { "CF-Connecting-IP": ip } }), env);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test("P1: the validator keys two addresses of one /64 identically, under its own namespace", async () => {
  const keys: string[] = [];
  const limiter = { limit: async (o: { key: string }) => { keys.push(o.key); return { success: false }; } };
  const env = { VALIDATOR_LIMITER: limiter, VALIDATOR_HOST_LIMITER: limiter };
  for (const ip of [ipv6A, ipv6B]) {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { "CF-Connecting-IP": ip, Accept: "application/json" } }), env);
    assert.equal(res.status, 429);
  }
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.ok(keys[0]!.startsWith("val:"));
});

test("P1: the parity check keys two addresses of one /64 identically, under its own namespace", async () => {
  const keys: string[] = [];
  const env = { PARITY_LIMITER: { limit: async (o: { key: string }) => { keys.push(o.key); return { success: false }; } } };
  for (const ip of [ipv6A, ipv6B]) {
    const res = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
      method: "POST",
      headers: { "CF-Connecting-IP": ip, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://turva.dev/tools" })
    }), env);
    assert.equal(res.status, 429);
  }
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.ok(keys[0]!.startsWith("parity:"));
});

test("P1: the site-wide 429 and the rate-limit guide say that IPv6 is counted by its /64 prefix", async () => {
  const res = await worker.fetch(new Request("https://turva.dev/"), { RATE_LIMITER: { limit: async () => ({ success: false }) } });
  assert.equal(res.status, 429);
  const body = await res.text();
  assert.match(body, /per client IP/);
  assert.match(body, /\/64 prefix/);
  const guide = await (await worker.fetch(new Request("https://turva.dev/guides/response-headers-for-agents.md"), {})).text();
  assert.match(guide, /\/64 prefix/);
});
