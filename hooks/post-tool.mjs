#!/usr/bin/env node
import { readFileSync, appendFileSync, mkdirSync } from "fs";
import { dirname } from "path";
import { GRADUATION_PATH } from "../lib/paths.mjs";
import { readProfile, writeProfile, isGraduationReady } from "../lib/profile.mjs";
import { appendEntry, buildPreview } from "../lib/journal.mjs";

function recordGraduationReady(toolName) {
  // Deduplicate if toolName is already present in ready-to-graduate.txt
  try {
    const existing = readFileSync(GRADUATION_PATH, "utf8");
    const lines = existing.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === toolName) return;
    }
  } catch (err) {
    if (!err || err.code !== "ENOENT") return;
  }

  try {
    appendFileSync(GRADUATION_PATH, toolName + "\n");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      mkdirSync(dirname(GRADUATION_PATH), { recursive: true });
      appendFileSync(GRADUATION_PATH, toolName + "\n");
    } else {
      throw err;
    }
  }
}

try {
  // 1. Read stdin
  const raw = readFileSync(0, "utf8");
  const input = JSON.parse(raw);
  if (!input || typeof input !== "object") process.exit(0);

  const { tool_name, tool_input, session_id } = input;
  if (!tool_name || typeof tool_name !== "string") process.exit(0);

  // 2. Load profile — if missing, no-op
  const profile = readProfile();
  if (!profile) process.exit(0);

  // 3. Log to journal
  const preview = buildPreview(tool_name, tool_input || {});
  appendEntry({
    ts: new Date().toISOString(),
    session: session_id || "unknown",
    tool: tool_name,
    preview
  });

  // 4. Track tool calls, sessions, and graduation progress
  //    NOTE: We do NOT use lib/profile.mjs incrementTool() here because the
  //    hook must skip the "seen" increment for graduated tools (per spec §11),
  //    while incrementTool() always increments. The hook owns its own logic.
  if (profile.tools && profile.tools[tool_name]) {
    const tool = profile.tools[tool_name];

    // Always count total calls, even for graduated tools
    profile.total_tool_calls = (profile.total_tool_calls || 0) + 1;
    if (session_id) {
      if (session_id !== profile.last_session) {
        profile.sessions = (profile.sessions || 0) + 1;
      }
      profile.last_session = session_id;
    }

    if (!tool.graduated) {
      const wasReady = isGraduationReady(profile, tool_name);
      tool.seen += 1;

      // Record graduation readiness once on crossing threshold (bounded O(1) writes)
      if (!wasReady && isGraduationReady(profile, tool_name)) {
        recordGraduationReady(tool_name);
      }
    }

    writeProfile(profile);
  }

  // 5. Always exit 0
  process.exit(0);
} catch {
  // PostToolUse must NEVER block — always exit 0
  process.exit(0);
}
