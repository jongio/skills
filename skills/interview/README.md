# interview

Interactive decision interview skill that scans the current conversation, plans, specs, and
context to surface open questions, ambiguities, contentious tradeoffs, and unstated assumptions,
then walks the user through focused interactive prompts with ranked options, pros/cons, and clear
recommendations.

## What it does

- **Surfaces what is unresolved:** Finds explicit TBDs, underspecified edge cases, contentious
  tradeoffs, and unstated assumptions while filtering out trivial convention questions.
- **Makes decisions easy:** Frames every choice with a scannable Decision Brief (impact, 2-4
  ranked options, pros/cons/tradeoffs, and a clear recommendation) before prompting via
  `ask_user`.
- **Supports deeper analysis:** Offers a `"Think more on that"` option to expand any choice into
  a multi-factor comparison matrix before deciding.
- **Stays read-only:** Produces a clean **Decision Log** of locked-in choices and deferred items
  without editing files or running mutating commands.

## Usage

```text
/interview
/interview auth and session expiry
/interview pre-done
```

## Install

```sh
npx skills add jongio/skills --skill interview
```

Reload your agent skills, then invoke `/interview`.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

The deterministic test checks the portable skill shape, workflow contract, and eval coverage. The
Vally capability eval verifies that the agent surfaces real decisions with tradeoffs and stays
read-only.

## License

MIT. See [LICENSE](LICENSE).
