// The coding agents that ubq knows.
/**
 * For each coding agent: its names for `ubq skill <agent>`, the
 * variables that it sets for the commands that it runs, and its
 * skill folder. The variables are the same list as pnpm.
 */
export const SKILL_DIRS: [names: string[], variables: string[], dir: string][] = [
  [['claude'], ['CLAUDECODE', 'CLAUDE_CODE'], '.claude/skills'],
  [['cursor'], ['CURSOR_AGENT'], '.cursor/skills'],
  [['gemini'], ['GEMINI_CLI'], '.gemini/skills'],
  [['copilot'], ['COPILOT_AGENT', 'COPILOT_CLI'], '.github/skills'],
  [
    ['codex', 'antigravity', 'agents'],
    ['ANTIGRAVITY_AGENT', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'AI_AGENT'],
    '.agents/skills',
  ],
]
