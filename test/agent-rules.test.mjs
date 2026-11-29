// Drift check for the instructions AI agents read. It fails when
//   - AGENTS.md (the canonical text) lacks the marked shared rule, doesn't put it first, lacks "## Code Review Rules",
//     or grows past what every agent reads (Devin stops at 16 KiB);
//   - .github/copilot-instructions.md doesn't hold a word-for-word copy of the marked rule;
//   - CLAUDE.md doesn't start with the exact line "@AGENTS.md", or restates the rule itself;
//   - .gemini/settings.json doesn't point Gemini at AGENTS.md;
//   - the rule names a file that doesn't exist.
// Run by `npm test` and by the CI job turnstile-guard. Never weaken it to make CI pass; fix the files instead.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BEGIN = "<!-- BEGIN shared-rule:paid-ai-turnstile -->";
const END = "<!-- END shared-rule:paid-ai-turnstile -->";
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function ruleBlock(rel) {
  const text = read(rel);
  const b = text.indexOf(BEGIN), e = text.indexOf(END);
  assert.ok(b >= 0 && e > b, `${rel} has the BEGIN and END markers, in that order`);
  assert.equal(text.indexOf(BEGIN, b + 1), -1, `${rel} has the rule once`);
  return { text, block: text.slice(b, e + END.length), start: b };
}

test("AGENTS.md holds the shared rule first, with Code Review Rules, under 16 KiB", () => {
  const { text, block, start } = ruleBlock("AGENTS.md");
  assert.ok(Buffer.byteLength(text) < 16 * 1024, "AGENTS.md stays under 16 KiB");
  const firstSection = text.search(/^## /m);
  assert.ok(start < firstSection, "the marked rule comes before any other section");
  assert.match(text, /^## Code Review Rules$/m, 'AGENTS.md has a "## Code Review Rules" section');
  const inner = block.slice(BEGIN.length, -END.length);
  assert.ok(!inner.includes("<!--"), "no rule text sits inside an HTML comment (Claude drops comments)");
  assert.match(inner, /^## /m, "the rule has a heading");
});

test(".github/copilot-instructions.md holds a word-for-word copy of the rule and points to AGENTS.md", () => {
  const canonical = ruleBlock("AGENTS.md").block;
  const copy = ruleBlock(".github/copilot-instructions.md");
  assert.equal(copy.block, canonical, "the marked rule must match AGENTS.md exactly");
  assert.match(copy.text, /AGENTS\.md/, "it points readers to AGENTS.md");
});

test('CLAUDE.md starts with "@AGENTS.md" and does not restate the rule', () => {
  const text = read("CLAUDE.md");
  assert.equal(text.split("\n")[0], "@AGENTS.md", 'the first line of CLAUDE.md is exactly "@AGENTS.md"');
  assert.match(text, /AGENTS\.md; open and follow it/, "a plain sentence sends tools without imports to AGENTS.md");
  assert.ok(!text.includes(BEGIN) && !text.includes(END), "CLAUDE.md imports the rule; it doesn't copy it");
});

test(".gemini/settings.json makes Gemini read AGENTS.md, and there is no separate GEMINI.md", () => {
  const settings = JSON.parse(read(".gemini/settings.json"));
  assert.deepEqual(settings, { context: { fileName: ["AGENTS.md", "GEMINI.md"] } });
  assert.ok(!fs.existsSync(path.join(ROOT, "GEMINI.md")), "no GEMINI.md copy to drift");
});

test("every file the rule names exists", () => {
  const { block } = ruleBlock("AGENTS.md");
  const files = [...block.matchAll(/`([\w./-]+\.(?:ts|js|mjs|jsonc|json|md|yml))`/g)].map((m) => m[1]);
  assert.ok(files.length >= 3, "the rule names its files");
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f}, named in the rule, exists`);
});
