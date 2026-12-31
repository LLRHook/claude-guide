import { appendFileSync, readFileSync, mkdirSync } from "fs";
import { dirname } from "path";
import { JOURNAL_PATH } from "./paths.mjs";

// ─── Date / Time Helpers ────────────────────────────────────────────────────

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

export function formatDate(isoString) {
  const d = new Date(isoString);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function formatTime(isoString) {
  const d = new Date(isoString);
  let hours = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  const mm = String(minutes).padStart(2, "0");
  return `${hours}:${mm} ${ampm}`;
}

// ─── Core I/O ───────────────────────────────────────────────────────────────

export function appendEntry(entry) {
  const line = JSON.stringify(entry) + "\n";
  try {
    appendFileSync(JOURNAL_PATH, line);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      mkdirSync(dirname(JOURNAL_PATH), { recursive: true });
      appendFileSync(JOURNAL_PATH, line);
    } else {
      throw err;
    }
  }
}

export function readEntries() {
  try {
    const raw = readFileSync(JOURNAL_PATH, "utf8");
    const entries = [];
    let start = 0;
    const len = raw.length;

    while (start < len) {
      let end = raw.indexOf("\n", start);
      if (end === -1) end = len;
      const line = raw.slice(start, end).trim();
      start = end + 1;
      if (!line) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        // skip corrupted lines
      }
    }

    return entries;
  } catch (err) {
    if (err.code === "ENOENT") return [];
    return [];
  }
}

export function countJournalSessions() {
  try {
    const raw = readFileSync(JOURNAL_PATH, "utf8");
    const sessions = new Set();
    let start = 0;
    const len = raw.length;

    while (start < len) {
      let end = raw.indexOf("\n", start);
      if (end === -1) end = len;
      const line = raw.slice(start, end).trim();
      start = end + 1;
      if (!line) continue;
      try {
        sessions.add(JSON.parse(line).session);
      } catch {
        // skip corrupted lines
      }
    }

    return sessions.size;
  } catch {
    return 0;
  }
}

// ─── Preview Builder ────────────────────────────────────────────────────────

export function buildPreview(toolName, toolInput) {
  switch (toolName) {
    case "Bash":
      return (toolInput.command || "").slice(0, 200);
    case "Read":
    case "Edit":
    case "Write":
      return (toolInput.file_path || "").slice(0, 200);
    case "Grep":
      return "(search)";
    case "Glob":
      return "(file search)";
    case "Agent":
      return "(agent task)";
    default:
      return "";
  }
}

// ─── Grouping ────────────────────────────────────────────────────────────────

export function groupBySessions(entries) {
  const map = new Map();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const sid = entry.session;
    let list = map.get(sid);
    if (!list) {
      list = [];
      map.set(sid, list);
    }
    list.push(entry);
  }

  const sessions = [];
  for (const [sessionId, sessionEntries] of map.entries()) {
    let isSorted = true;
    for (let i = 1; i < sessionEntries.length; i++) {
      if (sessionEntries[i].ts < sessionEntries[i - 1].ts) {
        isSorted = false;
        break;
      }
    }
    const sorted = isSorted
      ? sessionEntries
      : [...sessionEntries].sort((a, b) =>
          a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0
        );
    sessions.push({
      sessionId,
      date: sorted[0].ts,
      entries: sorted
    });
  }

  // Sort sessions newest first
  sessions.sort((a, b) =>
    a.date > b.date ? -1 : a.date < b.date ? 1 : 0
  );

  return sessions;
}

// ─── Renderers ───────────────────────────────────────────────────────────────

export function renderJournal(sessions, options = {}) {
  const { limit = 3, today = false, tool = null } = options;

  let filtered = sessions;

  if (today) {
    const todayStr = new Date().toISOString().slice(0, 10);
    filtered = filtered.filter(s => s.date.slice(0, 10) === todayStr);
  }

  if (tool) {
    filtered = filtered
      .map(s => ({
        ...s,
        entries: s.entries.filter(e => e.tool === tool)
      }))
      .filter(s => s.entries.length > 0);
  }

  filtered = filtered.slice(0, limit);

  if (filtered.length === 0) {
    return "No activity recorded yet. Start using Claude Code and your activity will appear here.";
  }

  const lines = ["Your Claude Code Activity Journal", ""];

  for (const session of filtered) {
    const dateLabel = formatDate(session.date);
    const count = session.entries.length;
    lines.push(`Session: ${dateLabel} (${count} tool call${count !== 1 ? "s" : ""})`);
    lines.push("─".repeat(38));

    for (const entry of session.entries) {
      const time = formatTime(entry.ts);
      const toolPadded = (entry.tool || "").padEnd(6);
      const preview = entry.preview ? ` → ${entry.preview}` : "";
      lines.push(`  ${time}  ${toolPadded}${preview}`);
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

export function renderStats(entries) {
  if (entries.length === 0) {
    return "No activity recorded yet.";
  }

  // Single O(N) pass: tool counts, unique sessions, min/max timestamps, and top Bash commands
  const toolCounts = Object.create(null);
  const sessionSet = new Set();
  const bashCounts = Object.create(null);
  let minTs = entries[0].ts;
  let maxTs = entries[0].ts;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    toolCounts[entry.tool] = (toolCounts[entry.tool] || 0) + 1;
    sessionSet.add(entry.session);
    if (entry.ts < minTs) minTs = entry.ts;
    if (entry.ts > maxTs) maxTs = entry.ts;
    if (entry.tool === "Bash" && entry.preview) {
      const cmd = entry.preview.trim();
      if (cmd) {
        bashCounts[cmd] = (bashCounts[cmd] || 0) + 1;
      }
    }
  }

  const total = entries.length;
  const sessionCount = sessionSet.size;
  const firstDate = formatDate(minTs);
  const lastDate = formatDate(maxTs);

  const topBash = Object.entries(bashCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  // Sort tools by count descending
  const sortedTools = Object.entries(toolCounts).sort((a, b) => b[1] - a[1]);
  const maxCount = sortedTools[0][1];
  const BAR_WIDTH = 20;

  const lines = [
    "Your Claude Code Stats",
    "",
    `Total tool calls:  ${total} across ${sessionCount} session${sessionCount !== 1 ? "s" : ""}`,
    `First session:     ${firstDate}`,
    `Last session:      ${lastDate}`,
    "",
    "Tool usage breakdown:"
  ];

  for (const [toolName, count] of sortedTools) {
    const filled = Math.round((count / maxCount) * BAR_WIDTH);
    const empty = BAR_WIDTH - filled;
    const bar = "\u2588".repeat(filled) + "\u2591".repeat(empty);
    const pct = Math.round((count / total) * 100);
    const namePadded = toolName.padEnd(6);
    lines.push(`  ${namePadded} ${bar} ${count}  (${pct}%)`);
  }

  if (topBash.length > 0) {
    lines.push("");
    lines.push("Most common commands:");
    for (const [cmd, count] of topBash) {
      lines.push(`  ${cmd.padEnd(20)} \u00d7 ${count}`);
    }
  }

  return lines.join("\n");
}
