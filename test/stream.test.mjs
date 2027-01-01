import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { groupBySessions, renderJournal, renderStats } from "../lib/journal.mjs";
import { cleanupTempHome, createTempHome, runCLI } from "./helpers.mjs";

const example = (session, ts, tool, preview) => ({ session, ts, tool, preview });
const first = example("a", "2025-01-01T12:00:00Z", "Read", "fictional");
const later = example("a", "2025-01-02T12:00:00Z", "Bash", "echo café 🍑");
const another = example("b", "2025-01-01T13:00:00Z", "Bash", "echo tea");

it("accepts one-shot streams and keeps original start dates even when filtering", () => {
  const rows = [later, another, first, { ...later, preview: "echo pie" }];
  const expected = renderJournal(groupBySessions(rows), { tool: "Bash" });
  const filtered = groupBySessions(rows.values(), "Bash");
  assert.equal(filtered[1].date, first.ts);
  assert.deepEqual(filtered[1].entries.map(e => e.preview), ["echo café 🍑", "echo pie"]);
  assert.equal(renderJournal(filtered), expected);
  assert.equal(renderStats(rows.values()), renderStats(rows));
  assert.equal(renderStats([].values()), renderStats([]));
});

it("reads CRLF, split UTF-8, damaged rows and an unterminated last record", t => {
  const { tempHome, guideDir } = createTempHome();
  t.after(() => cleanupTempHome(tempHome));
  const log = join(guideDir, "journal.jsonl");
  const part = JSON.stringify(later);
  const prefix = JSON.stringify(first) + "\r\nnull\n{bad}\n\n" + JSON.stringify({ ...first, tool: 7 }) + "\n";
  // Split the four-byte character at every interior byte of the 64 KiB boundary.
  for (const offset of [1, 2, 3]) {
    const pad = 65536 - offset - Buffer.byteLength(prefix + part.slice(0, part.indexOf("🍑")));
    writeFileSync(log, prefix + " ".repeat(pad) + part + "\r\n" + JSON.stringify(another));
    const result = runCLI(["journal", "--stats"], tempHome);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, renderStats([first, later, another]) + "\n");
  }
});

it("preserves a line larger than a block and skips a partial final append", t => {
  const { tempHome, guideDir } = createTempHome();
  t.after(() => cleanupTempHome(tempHome));
  const large = { ...first, preview: "a".repeat(150000) };
  writeFileSync(join(guideDir, "journal.jsonl"), JSON.stringify(large) + "\n" + '{"ts":');
  assert.equal(runCLI(["journal", "--stats"], tempHome).stdout, renderStats([first]) + "\n");
});

it("uses the displayed local calendar date for today", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const now = "2027-01-02T02:00:00Z";
    const entries = [
      { ...first, ts: "2027-01-01T22:30:00Z", preview: "same day" },
      { ...another, ts: "2027-01-02T09:30:00Z", preview: "tomorrow" }
    ];
    const result = renderJournal(groupBySessions(entries), { today: true, now });
    assert.match(result, /same day/);
    assert.doesNotMatch(result, /tomorrow/);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

it("distinguishes an unreadable journal from missing history", t => {
  const { tempHome, guideDir } = createTempHome();
  t.after(() => cleanupTempHome(tempHome));
  assert.match(runCLI(["journal", "--stats"], tempHome).stdout, /No activity/);
  mkdirSync(join(guideDir, "journal.jsonl"));
  const report = runCLI(["journal", "--stats"], tempHome);
  assert.equal(report.exitCode, 1);
  assert.match(report.stderr, /Could not read/);
  assert.equal(report.stdout, "");
});
