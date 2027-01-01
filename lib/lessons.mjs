import { readFileSync } from "node:fs";

// The same order breaks ties in the status summary and the next lesson.
export const TOOL_ORDER = ["Read", "Glob", "Write", "Grep", "Edit", "Agent", "Bash"];

export function progress(profile) {
  let graduated = 0;
  let unavailable = 0;
  const ready = [];
  let next;

  // Only render built-in names and validated counts, even for edited profiles.
  for (const name of TOOL_ORDER) {
    const tool = profile?.tools?.[name];
    if (tool?.graduated === true) {
      graduated++;
      continue;
    }
    if (tool?.graduated !== false ||
        !Number.isSafeInteger(tool.seen) || tool.seen < 0 ||
        !Number.isSafeInteger(tool.threshold) || tool.threshold < 1) {
      unavailable++;
      continue;
    }

    const remaining = tool.threshold - tool.seen;
    if (remaining <= 0) {
      ready.push(name);
    } else if (!next || remaining < next.remaining) {
      next = { name, remaining, seen: tool.seen, threshold: tool.threshold };
    }
  }

  return { ready, next, graduated, unavailable };
}

export function nextMilestone(profile) {
  const { ready, next, graduated, unavailable } = progress(profile);
  if (unavailable === TOOL_ORDER.length) return "Learning progress unavailable.";
  if (graduated === TOOL_ORDER.length) return "All tools graduated.";

  const lines = [`Graduated: ${graduated} of ${TOOL_ORDER.length} tools`];
  if (ready.length) lines.push(`Ready to graduate: ${ready.join(", ")}`);
  if (next) {
    const { name, seen, threshold, remaining } = next;
    lines.push(`Next: ${name} (${seen}/${threshold}) — ${remaining} more use${remaining === 1 ? "" : "s"}`);
  }
  if (unavailable) lines.push(`Tools with missing or invalid progress: ${unavailable}`);
  return lines.join("\n");
}

const lessons = {
  Read: {
    purpose: "Open a file to check a claim against the words on the page.",
    question: "A release note says the free trial lasts ten days. The pricing page says seven. Can checking the pricing page alone tell you which duration the app enforces?",
    answer: "It tells you what the page promises. Ask where the app sets the trial length and compare that value with both documents before suggesting a change."
  },
  Glob: {
    purpose: "Find files by name or location. You can list matching names before opening a single file.",
    question: "A project contains a recipe called Scones and a shopping list. You want a list of every Markdown file in that folder. Would you search names or the text inside the files?",
    answer: "Glob can list files with the chosen extension. Finding every mention of butter inside those files would be a text search."
  },
  Write: {
    purpose: "This tool creates a file or replaces its contents. Check the destination before you approve a draft.",
    question: "You want to compare a new welcome message with the original. What would you ask the assistant to do with the draft?",
    answer: "Ask for a new file with a distinct name and check that the destination is unused. Keep the first version available until you compare the two."
  },
  Grep: {
    purpose: "Look inside files for a phrase. Each match tells you where those words occur.",
    question: "A button still says Continue. A search finds the word in a translation and in an old test. Which match is visible to customers?",
    answer: "A search alone cannot tell. Check which translation the button uses, then verify the screen. Update the test only if the expected behavior changed."
  },
  Edit: {
    purpose: "This tool replaces a specific piece of text. Compare the original and proposed lines to check the result.",
    question: "A form and a receipt both say Send. Only the receipt should say Share. What would distinguish the correct match?",
    answer: "Ask for the surrounding receipt label and the target file. Check that one line changed and that the form still says Send."
  },
  Agent: {
    purpose: "An agent takes on a separate piece of work. A useful assignment says what to check and what evidence to return.",
    question: "Two reviewers are looking at the same recipe app. One checks ingredient amounts. What separate question could the other reviewer answer?",
    answer: "Ask the second reviewer to compare cooking times in the list and detail screens and report any example that differs. The two reviews now cover different claims."
  },
  Bash: {
    purpose: "Before running a command, ask what it will read, what it will change and how you will recognize success.",
    question: "An assistant proposes running the tests for one feature. It reports that zero tests failed. Is that enough to know the feature was tested?",
    answer: "Check how many tests ran and whether the intended feature appears in their names. Zero failures can also mean zero tests ran."
  }
};

export function lesson(name) {
  if (!TOOL_ORDER.includes(name)) throw new RangeError("Unknown lesson");
  const { purpose, question, answer } = lessons[name];
  return [`# ${name}`, purpose, "## Try it", question, "## Check your answer", answer].join("\n\n");
}

export function suggestedLesson(profile) {
  const { ready, next } = progress(profile);
  const name = ready[0] ?? next?.name;
  if (name) return lesson(name);
  return nextMilestone(profile) + "\nChoose a lesson by name, for example, claude-guide lesson Read.";
}


// Only built-in copy is used, so a shared copy never includes a profile or journal.
export function practiceBook() {
  const styles = readFileSync(new URL("../data/lessons.css", import.meta.url), "utf8");
  const number = index => String(index + 1).padStart(2, "0");
  const names = TOOL_ORDER.map((name, i) =>
    `<a href="#${name}"><span>${number(i)}</span>${name}</a>`
  ).join("\n");
  const questions = TOOL_ORDER.map((name, i) => {
    const { purpose, question, answer } = lessons[name];
    return `<section id="${name}" tabindex="-1" aria-labelledby="heading-${name}">
      <h2 id="heading-${name}"><span>${number(i)}</span>${name}</h2>
      <div class="prompt">
        <p>${purpose}</p>
        <p class="question">${question}</p>
        <details><summary>Check your answer<span class="sr"> for ${name}</span></summary>
          <p>${answer}</p>
        </details>
      </div>
    </section>`;
  }).join("\n");
  const key = TOOL_ORDER.map((name, i) =>
    `<div><h3>${number(i)} / ${name}</h3><p>${lessons[name].answer}</p></div>`
  ).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Before you say yes · Claude Guide</title>
<style>${styles}</style>
</head>
<body>
<main id="start">
  <header>
    <div class="mark"><b>Claude Guide</b><span>Practice book</span></div>
    <h1>Before you say <em>yes</em></h1>
    <p>What will the assistant do next? Try these seven situations, then open each answer to check your reasoning.</p>
  </header>
  <nav aria-label="Practice by tool">${names}</nav>
  ${questions}
  <footer><a href="#start">Back to the start</a><span>Print for a separate answer key.</span></footer>
  <div class="key"><h2>Answer key</h2>${key}</div>
</main>
</body>
</html>\n`;
}
