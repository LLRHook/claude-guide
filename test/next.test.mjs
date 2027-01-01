import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanupTempHome, createTempHome, makeTestProfile, runCLI, writeTempProfile,
} from "./helpers.mjs";

// Trace attempted file reads in the CLI process, including failed reads. The
// regular status command is a positive control for the legacy journal path.
function tracedStatus(tempHome, args, command = "status") {
  const probe = `
    const fs = require("node:fs");
    const path = require("node:path");
    const root = path.join(require("node:os").homedir(), ".claude") + path.sep;
    function trace(api, method) {
      const original = api[method];
      api[method] = (file, ...rest) => {
        if (typeof file === "string" && file.startsWith(root)) {
          if (method !== "openSync" || path.basename(file) === "journal.jsonl") {
            console.error(method + " " + path.basename(file));
          }
        }
        return original(file, ...rest);
      };
    }
    for (const method of ["openSync", "readFileSync", "readFile", "createReadStream", "writeFileSync", "appendFileSync"]) {
      trace(fs, method);
    }
    trace(fs.promises, "readFile");
    require("node:module").syncBuiltinESMExports();
    import("./bin/cli.mjs");
  `;
  const result = spawnSync(process.execPath, ["-e", probe, "cli", command, ...args], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, HOME: tempHome, USERPROFILE: tempHome },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  return { stdout: result.stdout, io: result.stderr.trim().split(/\r?\n/).filter(Boolean) };
}

describe("CLI: status --next", () => {
  let tempHome, guideDir, profile;

  beforeEach(() => {
    ({ tempHome, guideDir } = createTempHome());
    profile = makeTestProfile();
  });
  afterEach(() => cleanupTempHome(tempHome));

  function check(expected) {
    writeTempProfile(guideDir, profile);
    assert.deepEqual(runCLI(["status", "--next"], tempHome), {
      exitCode: 0, stdout: expected + "\n", stderr: "",
    });
  }

  it("breaks ties in status order regardless of profile key order", () => {
    profile.tools = Object.fromEntries(Object.entries(profile.tools).reverse());
    check("Graduated: 0 of 7 tools\nNext: Read (0/5) — 5 more uses");
    profile.tools.Grep.seen = 6;
    profile.tools.Write.seen = 6;
    check("Graduated: 0 of 7 tools\nNext: Write (6/8) — 2 more uses");
  });

  it("ranks by uses left, lists ready tools once and skips graduates", () => {
    profile.tools.Read.graduated = true;
    profile.tools.Grep.seen = 8;
    profile.tools.Edit.seen = 14;
    profile.tools.Glob.seen = 4;
    profile.tools.Bash.seen = 13;
    check("Graduated: 1 of 7 tools\nReady to graduate: Grep, Edit\nNext: Glob (4/5) — 1 more use");
  });

  it("distinguishes readiness from completion even with no next tool", () => {
    for (const tool of Object.values(profile.tools)) tool.graduated = true;
    profile.tools.Agent = { seen: 3, threshold: 3, graduated: false };
    check("Graduated: 6 of 7 tools\nReady to graduate: Agent");
    profile.tools.Agent.graduated = true;
    check("All tools graduated.");
  });

  it("ignores unknown names and invalid fields without printing profile text", () => {
    profile.tools["fictional/session-id"] = { seen: 4, threshold: 4, graduated: false };
    delete profile.tools.Read.seen;
    profile.tools.Glob.threshold = 0;
    profile.tools.Write.seen = -1;
    profile.tools.Grep.seen = 1.5;
    profile.tools.Edit.graduated = "false";
    profile.tools.Agent.threshold = Number.MAX_SAFE_INTEGER + 1;
    profile.tools.Bash = { seen: 2, threshold: 4, graduated: false };
    check("Graduated: 0 of 7 tools\nNext: Bash (2/4) — 2 more uses\nTools with missing or invalid progress: 6");
    profile.tools.Bash.seen = "echo fictional";
    check("Learning progress unavailable.");
  });

  it("reads only the profile when it is absent, corrupt or missing counters", () => {
    for (const data of [undefined, "{broken", '{"tools":null}', '{"tools":{"Read":{}}}']) {
      if (data) writeFileSync(join(guideDir, "profile.json"), data);
      assert.deepEqual(tracedStatus(tempHome, ["--next"]), {
        stdout: "Learning progress unavailable.\n", io: ["readFileSync profile.json"],
      });
    }
  });

  it("reads the profile once and the journal zero times with 50,000 legacy entries", () => {
    profile.total_tool_calls = 50000;
    profile.sessions = 0;
    profile.last_session = "fictional-id";
    profile.level = "fictional-level";
    profile.tools.Read.seen = 5;
    profile.tools.Glob.seen = 4;
    writeTempProfile(guideDir, profile);
    const entry = JSON.stringify({
      session: "fictional-id", ts: "2024-02-03T12:34:56Z",
      tool: "Bash", preview: "echo /fictional/path",
    });
    writeFileSync(join(guideDir, "journal.jsonl"), (entry + "\n").repeat(50000));
    const before = readFileSync(join(guideDir, "profile.json"));

    const full = tracedStatus(tempHome, []);
    assert.deepEqual(full.io, ["readFileSync profile.json", "openSync journal.jsonl"]);
    assert.match(full.stdout, /50000 tool calls across 1 session/);
    assert.deepEqual(tracedStatus(tempHome, ["--next"]), {
      stdout: "Graduated: 0 of 7 tools\nReady to graduate: Read\nNext: Glob (4/5) — 1 more use\n",
      io: ["readFileSync profile.json"],
    });
    assert.deepEqual(readFileSync(join(guideDir, "profile.json")), before);
    assert.deepEqual(readdirSync(guideDir).sort(), ["journal.jsonl", "profile.json"]);
  });

  it("lessons choose ready, nearest and explicit tools without reading the journal", () => {
    profile.tools.Grep.seen = 8;
    profile.tools.Read.seen = 4;
    profile.tools["fictional/path"] = { seen: 5, threshold: 2, graduated: false };
    writeTempProfile(guideDir, profile);
    const first = tracedStatus(tempHome, [], "lesson");
    assert.match(first.stdout, /^# Grep\n/);
    assert.doesNotMatch(first.stdout, /fictional/);
    assert.deepEqual(first.io, ["readFileSync profile.json"]);
    profile.tools.Grep.graduated = true;
    writeTempProfile(guideDir, profile);
    assert.match(tracedStatus(tempHome, [], "lesson").stdout, /^# Read\n/);
    const explicit = tracedStatus(tempHome, ["Edit"], "lesson");
    assert.match(explicit.stdout, /^# Edit\n/);
    assert.deepEqual(explicit.io, []);
    const standalone = tracedStatus(tempHome, ["--book", join(tempHome, "practice.html")], "lesson");
    assert.deepEqual(standalone.io, []);
  });
});
