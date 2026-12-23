# Notes for Claude

@AGENTS.md

Checks before each commit:

```
npm run lint            # fixes lint and format problems; must exit 0
npx tsc                 # must print nothing
node src/cli.ts         # the tool runs its own tests: all pass
npm run bench -- --only ubq --check   # speed guards (builds first)
```

When you change a behavior or add a feature, update each statement
that the change makes wrong in `README.md`, `GUIDE.md`,
`CONVERT.md`, `skills/use-ubq/SKILL.md`, and the pages of the
`PAGES` list in `scripts/site.ts`. The site publishes them for
agents.

GitHub issues:

- When you post an issue or a comment with a question that waits
  for an answer, apply the `question` label.
- To find work to pick up, look for issues with the `answered`
  label. When you start on one, remove `answered`. If more
  questions come up that need answers, apply `question` again.
