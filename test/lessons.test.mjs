import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lesson, practiceBook, suggestedLesson, TOOL_ORDER } from "../lib/lessons.mjs";
import { cleanupTempHome, createTempHome, makeTestProfile, runCLI } from "./helpers.mjs";

it("every lesson has a matching printable question and answer", () => {
  const html = practiceBook();
  assert.doesNotMatch(html, /<script|https?:|<form|<iframe/i);
  assert.equal(html.match(/<details>/g).length, 7);
  for (const name of TOOL_ORDER) {
    const [heading, purpose, ask, question, check, answer] = lesson(name).split("\n\n");
    assert.equal(heading, "# " + name);
    assert.equal(ask, "## Try it");
    assert.equal(check, "## Check your answer");
    assert.ok(html.includes('href="#' + name + '"') && html.includes('id="' + name + '"'));
    for (const part of [purpose, question, answer]) assert.ok(part && html.includes(part));
    assert.equal(html.split(answer).length, 3);
  }
  assert.throws(() => lesson("toString"), RangeError);
});

it("never invents a recommendation for an absent or completed profile", () => {
  assert.match(suggestedLesson(null), /^Learning progress unavailable\./);
  const profile = makeTestProfile();
  for (const tool of Object.values(profile.tools)) tool.graduated = true;
  assert.match(suggestedLesson(profile), /^All tools graduated\./);
});

it("accepts a named lesson without setup and rejects unexpected arguments", t => {
  const { tempHome } = createTempHome();
  t.after(() => cleanupTempHome(tempHome));
  assert.equal(runCLI(["lesson", "edit"], tempHome).stdout, lesson("Edit") + "\n");
  for (const args of [["bad"], ["edit", "read"], ["--book"], ["--book", "x.txt"]]) {
    assert.equal(runCLI(["lesson", ...args], tempHome).exitCode, 2);
  }
});

it("writes a self-contained copy once and refuses to replace it", t => {
  const { tempHome } = createTempHome();
  t.after(() => cleanupTempHome(tempHome));
  const path = join(tempHome, "practice book.html");
  const args = ["lesson", "--book", path];
  assert.equal(runCLI(args, tempHome).exitCode, 0);
  assert.equal(readFileSync(path, "utf8"), practiceBook());
  assert.equal(runCLI(args, tempHome).exitCode, 1);
  assert.equal(readFileSync(path, "utf8"), practiceBook());
});
