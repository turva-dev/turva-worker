import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// K7 of the ChatGPT deep read of 2026-12-13 (U/n51), the behaviour behind the sentence. The validator page lists what
// "the same responses" means, and up to site 3.292.0 the list named a "followed redirect" only. Two home pages that
// both answer 302 and are not followed, one without a Location header and one pointing at another host, match in
// every other item of that list and still give different check details. So the list has to name the redirect's
// Location, which is what test/outside-read-2026-12-13.test.ts pins in the page text. Neither of these two home page
// redirects is followed, the first because it has no Location and the second because it points at another host. The
// llms.txt request and the home page request each follow an allowed same-host redirect
// (test/validator-sl-2026-12-08.test.ts), so the sentence says each redirect's Location.

interface Check { id: string; status: string; detail: string }
const GOOD = "# Example\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n";

async function run(home: () => Response): Promise<{ checks: Check[]; summary: string }> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url === "https://example.com/llms.txt") return new Response(GOOD, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (url.startsWith("https://example.com/")) return home();
    throw new Error("unexpected fetch to " + url);
  }) as typeof fetch;
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv() as never, {} as never);
    assert.equal(res.status, 200);
    const body = JSON.parse(await res.text());
    return { checks: body.checks, summary: body.summary };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("K7: two unfollowed home page redirects that differ only in the Location header give different check details", async () => {
  const a = await run(() => new Response("", { status: 302 }));
  const b = await run(() => new Response("", { status: 302, headers: { location: "https://example.org/" } }));
  // Same llms.txt bytes, status and Content-Type, same home page status, no HTML head and no Link header in either run.
  assert.deepEqual(a.checks.map((c) => [c.id, c.status]), b.checks.map((c) => [c.id, c.status]), "the same checks with the same statuses");
  const differing = a.checks.filter((c, i) => c.detail !== b.checks[i]!.detail).map((c) => c.id);
  assert.ok(differing.length > 0, "at least one detail text differs between the two runs");
  // The page sentence therefore names the Location target among the same responses.
  const page = (await (await worker.fetch(new Request("https://turva.dev/llms-txt-validator.md"), validatorEnv() as never, {} as never)).text()).replace(/\s+/g, " ");
  assert.ok(page.includes("Link header and each redirect's Location."));
});
