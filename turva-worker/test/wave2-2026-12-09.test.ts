import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Wave 2 of the ChatGPT outside read of 2026-12-08 (evening), items K6 and K7 (Erik decided both on 2026-12-09).
// K6: the retest script is turva.dev's own copy on every route, not only on the route where it does the fixes.
// K7: /legal names the purpose for which a backup is restored and says how the 16-week rule meets the restore
// point of overlapping engagements.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path), env, {});
const text = async (path: string) => (await get(path)).text();

// 2026-12-27 (round 38 K11): the sentence says product record, the name the rest of the sample uses for the same data.
test("K6: the retest sentence names turva.dev's own copy of the script and the confirmed product record", async () => {
  const md = await text("/samples/audit-report.md");
  const lines = md.split("\n").filter((l) => l.includes("In every case the retest is the same"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /turva\.dev runs its own copy of the whole-catalog script from F1 against the live site and the product record that the company has confirmed, and its output goes into the retest report/);
  assert.doesNotMatch(lines[0], /the whole-catalog script from F1 is run against the live site/);
});

test("K6: no home says the retest script exists only when turva.dev does the fixes", async () => {
  const md = await text("/samples/audit-report.md");
  assert.match(md, /On every route turva\.dev also runs its own copy of the script at the retest\./);
  assert.match(md, /which turva\.dev runs from its own copy on every route/);
});

test("K7: /legal names the purpose for which a backup is restored", async () => {
  const md = await text("/legal.md");
  assert.match(md, /A backup is restored only to recover material that was lost or damaged during the engagement, and never for any other purpose\./);
  assert.doesNotMatch(md, /A backup is never restored for any other purpose/);
});

test("K7: the overlap paragraph ties the restore point to the 16-week backup rule", async () => {
  const md = await text("/legal.md");
  assert.match(md, /which can be more than thirty days after the earlier one closed\. Its backups follow the 16-week rule from the day that copy is removed, so in that case the earlier client's material can stay in backups longer than the example above shows\./);
});

test("K7: /services ties the overlap restore point to the 16-week backup rule", async () => {
  const md = await text("/services.md");
  assert.match(md, /the later one's restore point also holds the earlier client's folder\. That copy is removed within thirty days of the later engagement closing, and its backups are gone within 16 weeks of that removal\./);
});
