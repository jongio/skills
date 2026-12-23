# release-doctor

Use the existing runbook. "Release this private" sends green main to the authorized testers. "Release this public" promotes each platform's current tester build to its confirmed public destination without another prompt.

## Install

```sh
npx skills add jongio/skills --skill release-doctor
```

Reload your agent skills, then invoke `/release-doctor`.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

The deterministic test checks the portable skill shape. The Vally capability eval verifies that
the agent follows the workflow.

## License

MIT. See [LICENSE](LICENSE).
