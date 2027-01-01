import { appendFileSync, closeSync, mkdirSync, openSync, readSync } from "fs";
import { StringDecoder } from "node:string_decoder";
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

// Keep one block and the unfinished line. A code point can span two
// blocks, and an interrupted append can leave a partial record at EOF.
export function* journalEntries() {
  let file;
  try {
    file = openSync(JOURNAL_PATH, "r");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let tail = "";
    while (true) {
      const count = readSync(file, buffer, 0, buffer.length, null);
      const data = tail + (count ? decoder.write(buffer.subarray(0, count)) : decoder.end() + "\n");
      let start = 0;
      for (let end; (end = data.indexOf("\n", start)) !== -1; start = end + 1) {
        const line = data.slice(start, end).trim();
        if (!line) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof entry?.ts === "string" && typeof entry.session === "string" &&
            typeof entry.tool === "string" && (entry.preview == null || typeof entry.preview === "string")) {
          yield entry;
        }
      }
      if (!count) return;
      tail = data.slice(start);
    }
  } finally {
    closeSync(file);
  }
}

export function readEntries() {
  return Array.from(journalEntries());
}

export function countJournalSessions() {
  const sessions = new Set();
  for (const entry of journalEntries()) sessions.add(entry.session);
  return sessions.size;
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

export function groupBySessions(entries, tool = null) {
  const byId = new Map();
  for (const entry of entries) {
    let session = byId.get(entry.session);
    if (!session) {
      session = { sessionId: entry.session, date: entry.ts, entries: [] };
      byId.set(entry.session, session);
    }
    // Preserve the session start and tie order even if the first entry
    // didn't match the selected tool. Only keep the previews we will show.
    if (entry.ts < session.date) session.date = entry.ts;
    if (!tool || entry.tool === tool) session.entries.push(entry);
  }

  const sessions = Array.from(byId.values());
  for (const session of sessions) {
    const rows = session.entries;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].ts < rows[i - 1].ts) {
        rows.sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
        break;
      }
    }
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
    const todayLabel = formatDate(options.now ?? new Date());
    filtered = filtered.filter(s => formatDate(s.date) === todayLabel);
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
  // Single O(N) pass: tool counts, unique sessions, min/max timestamps, and top Bash commands
  const toolCounts = Object.create(null);
  const sessionSet = new Set();
  const bashCounts = Object.create(null);
  let total = 0;
  let minTs, maxTs;

  for (const entry of entries) {
    if (total === 0) minTs = maxTs = entry.ts;
    total++;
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

  if (!total) return "No activity recorded yet.";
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
