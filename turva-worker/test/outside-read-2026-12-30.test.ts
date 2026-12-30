import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { visibleText } from "../test-support/html-text.ts";

// The outside read of 2026-12-30, K1: the sentence of the legal page that deletes client material within thirty days named the law as the
// only exception, while other sections of the same page describe copies that stay longer. The sentence after it says where they are.
const SENTENCE = "Some copies can outlast that, as described below for backups and in the sections AI tools and Where the work runs.";
const text = async (path: string, accept: string) => (await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), {})).text();

test("K1: every home of the thirty-day deletion sentence on the legal page is followed by the sentence on the copies that outlast it", async () => {
  for (const t of [await text("/legal.md", "text/markdown"), visibleText(await text("/legal", "text/html")), await text("/llms-full.txt", "text/plain")]) {
    assert.ok(t.includes("it is deleted from them within thirty days of the engagement closing. " + SENTENCE + " The engagement closes on the day"), t.slice(0, 60));
  }
});

test("K1: each place that the sentence names describes a copy that stays longer", async () => {
  const md = await text("/legal.md", "text/markdown");
  const section = (name: string) => {
    const at = md.indexOf("\n### " + name + "\n");
    assert.ok(at > md.indexOf(SENTENCE) || name === "Client material", name + " comes after the sentence");
    return md.slice(at, md.indexOf("\n### ", at + 5));
  };
  assert.match(section("Client material").split(SENTENCE)[1]!, /has left every backup within 16 weeks of its deletion/);
  assert.match(section("AI tools"), /are kept for up to two years/);
  assert.match(section("Where the work runs"), /which can be more than thirty days after the earlier one closed/);
});
