// The prompt an agent gets about a review page: what the owner hands to an agent
// so it starts polling; the review page's "Copy agent prompt" menu item fetches it from the server
// (`GET /s/:id/agent-prompt`), which knows the file and its project. It teaches the loop `austere-axi --help` documents (one poll
// for the page's project). It carries no key, token, invite link or note text.
import { quote } from "./paths.ts";

const BIN = "austere-axi";

/** The LOOKS rule of `--help`, one line each; HELP indents them. */
export const LOOKS_RULE: readonly string[] = [
  "The reviewer judges how the page looks. Do not open, screenshot or inspect the page",
  "yourself (browser tools, curl, headless runs) unless the user asks: check ok + open is",
  "done. Render failures come back through poll. When the user asks you to verify the",
  `page, run \`${BIN} check --render <file>\` (headless Chrome, text report, no image).`,
];

export interface AgentPromptInput {
  /** The review's file (canonical path); `poll` takes it. */
  file: string;
  /** The page's project, when no agent polls it yet: `ref` names it for `--project` from any folder. Absent: the prompt names the page poll. */
  project?: { name: string; ref: string };
}

export function agentPrompt({ file, project }: AgentPromptInput): string {
  const f = quote(file);
  const lines = [
    `Listen for feedback on my austere-axi review page and revise it as notes arrive.`,
    ``,
    `File: ${file}`,
  ];
  // One loop: a project poll covers this page and every other page of its project. Without a project, the page poll, which takes only this page.
  const poll = project ? `${BIN} poll --project ${quote(project.ref)}` : `${BIN} poll ${f}`;
  lines.push(
    ``,
    `1. Run \`${poll}\`. It returns when I send notes${project ? `, one batch per page of ${project.name} (this one included), each naming its file` : ""}. If it returns status: timeout, run it again. If your harness wakes you when a background job ends, run it as one.`,
    `2. For each batch: change that page with \`${BIN} patch <file>\` (send only the changed statements on stdin), then \`${BIN} reply <file> --cursor <n> --agent-reply "<one line: what changed>"\` with the cursor the poll printed. Then \`${poll} --cursor <n>\` to listen again.`,
    `3. A batch with \`final: true\` means I pressed Done or Send & finish: that page is done. Apply it and reply; keep polling while another page you opened is still in review, else stop and continue in chat. A note I send later waits for your next poll. On status: replaced, a newer poll took over (maybe your own): stop that one.`,
  );
  lines.push(``, `Do not open, screenshot or inspect the page unless I ask.`);
  return lines.join("\n");
}
