# gut-check

Pre-code product, UX, and first-principles design check that tests entry-point
fit, deferred-slice API debt, real-world signal quality, reversibility, and
sunk-cost bias before coding or shipping.

## Install

```sh
npx skills add jongio/skills --skill gut-check
```

Reload your agent skills, then invoke `/gut-check` on any planned feature,
architecture choice, or pre-existing branch work.

## What it checks

- **Greenfield reframe:** What surface and design you would pick from scratch
  today, and what real constraints explain any gap.
- **Entry point and user fit:** How the feature surfaces to users in plain
  English, and whether it belongs where users expect it.
- **Slice value, reversibility, and public API debt:** Whether a reduced slice
  around a deferred UI or prerequisite delivers standalone value or creates
  premature public API/CLI debt.
- **Real-world signal quality:** Whether static or partial heuristics produce
  noisy `unlinked`/`unknown` states or shallow labels that give false comfort.
- **Sunk-cost detector:** Evaluates pre-existing branch commits and unshipped
  names on merit rather than inertia.
- **Simplicity, YAGNI, dependencies, explainability, regret, and opportunity
  cost:** Flags unnecessary complexity while fast-pathing localized, easily
  reversible internal fixes.

## Verdicts

- `PROCEED`: Clear user fit and standalone value (including fast-path fixes).
- `ASK_USER`: Material trade-offs exist; pause and confirm with the user before
  writing tests or code.
- `WAIT_OR_REDESIGN`: The slice creates lasting public API/CLI debt or noisy
  output without standalone value; recommend waiting or redesigning.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

The deterministic test checks the portable skill shape and required lenses.
The Vally capability eval verifies that the agent applies the design lenses,
fast-paths localized fixes, catches sunk-cost bias, and remains read-only.

## License

MIT. See [LICENSE](LICENSE).
