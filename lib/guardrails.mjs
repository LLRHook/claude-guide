import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { join, dirname } from "path";

// ─── Lazy Pattern Loading & Tool Indexing (loaded once on first evaluation) ──

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const patternsPath = join(__dirname, "..", "data", "dangerous-patterns.json");

let loaded = false;
let permanentByTool = new Map();
let permanentWildcard = [];
let beginnerByTool = new Map();
let beginnerWildcard = [];
let sensitiveRules = [];

function indexRules(rules, byTool, wildcard) {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.tool === undefined) {
      wildcard.push(rule);
    } else if (Array.isArray(rule.tool)) {
      for (let j = 0; j < rule.tool.length; j++) {
        const t = rule.tool[j];
        let list = byTool.get(t);
        if (!list) {
          list = [];
          byTool.set(t, list);
        }
        list.push(rule);
      }
    } else {
      let list = byTool.get(rule.tool);
      if (!list) {
        list = [];
        byTool.set(rule.tool, list);
      }
      list.push(rule);
    }
  }
}

function ensurePatternsLoaded() {
  if (loaded) return;
  loaded = true;

  try {
    const rawPatterns = JSON.parse(readFileSync(patternsPath, "utf8"));
    indexRules(rawPatterns.permanent || [], permanentByTool, permanentWildcard);
    indexRules(rawPatterns.beginner || [], beginnerByTool, beginnerWildcard);
    sensitiveRules = rawPatterns.sensitive_file_warning || [];
  } catch {
    // Patterns file unavailable — all rule indices stay empty, guardrails no-op
    permanentByTool = new Map();
    permanentWildcard = [];
    beginnerByTool = new Map();
    beginnerWildcard = [];
    sensitiveRules = [];
  }
}

// ─── Internal Helpers ────────────────────────────────────────────────────────

function testRuleInput(rule, toolInput) {
  if (typeof rule.field === "string") {
    const v = toolInput[rule.field];
    if (typeof v !== "string" || v.length === 0) return false;
    let re = rule.compiled;
    if (!re) {
      re = new RegExp(rule.pattern, rule.flags || "");
      rule.compiled = re;
    }
    return re.test(v);
  }

  if (Array.isArray(rule.fields)) {
    const fields = rule.fields;
    let re = rule.compiled;
    for (let i = 0; i < fields.length; i++) {
      const v = toolInput[fields[i]];
      if (typeof v !== "string" || v.length === 0) continue;
      if (!re) {
        re = new RegExp(rule.pattern, rule.flags || "");
        rule.compiled = re;
      }
      if (re.test(v)) return true;
    }
  }

  return false;
}

function findMatchingRule(byTool, wildcard, toolName, toolInput) {
  const scoped = byTool.get(toolName);
  if (scoped) {
    for (let i = 0; i < scoped.length; i++) {
      if (testRuleInput(scoped[i], toolInput)) return scoped[i];
    }
  }
  for (let i = 0; i < wildcard.length; i++) {
    if (testRuleInput(wildcard[i], toolInput)) return wildcard[i];
  }
  return null;
}

function findSensitiveMatch(toolName, toolInput) {
  for (let i = 0; i < sensitiveRules.length; i++) {
    const rule = sensitiveRules[i];
    if (rule.tool !== undefined) {
      if (Array.isArray(rule.tool)) {
        if (!rule.tool.includes(toolName)) continue;
      } else if (toolName !== rule.tool) {
        continue;
      }
    }
    if (testRuleInput(rule, toolInput)) return rule;
  }
  return null;
}

export function formatBlockMessage(rule) {
  return [
    `\uD83D\uDED1 ${rule.title}`,
    "",
    "What was about to happen:",
    `  ${rule.what}`,
    `  ${rule.analogy}`,
    "",
    "What you should do:",
    `  ${rule.suggestion}`
  ].join("\n");
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Evaluate guardrails without requiring a profile upfront.
 * Returns null when no rule matches (fast allow path), or a match descriptor:
 *   - { tier: "permanent", rule }
 *   - { tier: "beginner", rule, sensitiveRule }
 *   - { tier: "sensitive", rule }
 */
export function matchGuardrails(toolName, toolInput) {
  try {
    if (!toolName || !toolInput || typeof toolInput !== "object") {
      return null;
    }

    ensurePatternsLoaded();

    // 1. Permanent rules (always enforced)
    const permanentMatch = findMatchingRule(permanentByTool, permanentWildcard, toolName, toolInput);
    if (permanentMatch) {
      return { tier: "permanent", rule: permanentMatch };
    }

    // 2. Beginner rules (enforced only when profile.level === "beginner")
    const beginnerMatch = findMatchingRule(beginnerByTool, beginnerWildcard, toolName, toolInput);
    if (beginnerMatch) {
      // Preserve fallthrough warning if caller is intermediate
      const sensitiveRule = findSensitiveMatch(toolName, toolInput);
      return { tier: "beginner", rule: beginnerMatch, sensitiveRule };
    }

    // 3. Sensitive file warnings (all levels)
    const sensitiveMatch = findSensitiveMatch(toolName, toolInput);
    if (sensitiveMatch) {
      return { tier: "sensitive", rule: sensitiveMatch };
    }

    return null;
  } catch {
    return null;
  }
}

export function checkGuardrails(toolName, toolInput, profile) {
  try {
    if (!toolName || !toolInput || typeof toolInput !== "object") {
      return { blocked: false, warning: null, message: null };
    }

    ensurePatternsLoaded();

    // 1. Permanent rules (always enforced)
    const permanentMatch = findMatchingRule(permanentByTool, permanentWildcard, toolName, toolInput);
    if (permanentMatch) {
      return { blocked: true, warning: null, message: formatBlockMessage(permanentMatch) };
    }

    // 2. Beginner rules (only for beginner level)
    if (profile?.level === "beginner") {
      const beginnerMatch = findMatchingRule(beginnerByTool, beginnerWildcard, toolName, toolInput);
      if (beginnerMatch) {
        return { blocked: true, warning: null, message: formatBlockMessage(beginnerMatch) };
      }
    }

    // 3. Sensitive file warnings (all levels)
    const sensitiveMatch = findSensitiveMatch(toolName, toolInput);
    if (sensitiveMatch) {
      return { blocked: false, warning: sensitiveMatch.message, message: null };
    }

    return { blocked: false, warning: null, message: null };
  } catch {
    return { blocked: false, warning: null, message: null };
  }
}
