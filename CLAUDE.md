# Notes for Claude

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
