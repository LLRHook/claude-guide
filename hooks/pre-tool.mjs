#!/usr/bin/env node
import { readFileSync } from "fs";
import { matchGuardrails, formatBlockMessage } from "../lib/guardrails.mjs";

function run() {
  // 1. Read stdin synchronously
  const raw = readFileSync(0, "utf8");
  const input = JSON.parse(raw);
  if (!input || typeof input !== "object") process.exit(0);

  const { tool_name, tool_input } = input;
  if (!tool_name || !tool_input || typeof tool_input !== "object") process.exit(0);

  // 2. Fast path: evaluate guardrails before touching profile.json or importing profile/paths/os.
  //    If no rule matches, exit 0 synchronously (same outcome for missing, beginner, and intermediate profiles).
  const match = matchGuardrails(tool_name, tool_input);
  if (!match) process.exit(0);

  // 3. Load profile only when a rule matched — if missing, allow everything (graceful degradation)
  import("../lib/profile.mjs")
    .then(({ readProfile }) => {
      const profile = readProfile();
      if (!profile) process.exit(0);

      // 4. Permanent block
      if (match.tier === "permanent") {
        process.stderr.write(formatBlockMessage(match.rule) + "\n");
        process.exit(2);
      }

      // 5. Beginner-only block (or fallthrough sensitive warning for intermediate)
      if (match.tier === "beginner") {
        if (profile.level === "beginner") {
          process.stderr.write(formatBlockMessage(match.rule) + "\n");
          process.exit(2);
        }
        if (match.sensitiveRule) {
          process.stderr.write(match.sensitiveRule.message + "\n");
        }
        process.exit(0);
      }

      // 6. Sensitive file warning (non-blocking)
      if (match.tier === "sensitive") {
        process.stderr.write(match.rule.message + "\n");
      }

      process.exit(0);
    })
    .catch(() => {
      // Graceful degradation — never block on error
      process.exit(0);
    });
}

try {
  run();
} catch {
  // Graceful degradation — never block on error
  process.exit(0);
}
