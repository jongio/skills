# create-canvas-app

Build **GitHub Copilot App canvas extensions** the right way, fast - a no-build
Preact + htm kit packaged as a Copilot skill.

A canvas is an interactive side-panel surface the Copilot agent can open and
drive: dashboards, editors, trackers, boards, document previews.

![A Stock Ticker canvas built with the kit - live quote cards with sparklines, filters, and a watchlist, themed to match GitHub.](docs/stock-ticker.png)

> A Stock Ticker canvas built with the kit: live quote cards with sparklines,
> filter/sort tabs, and a watchlist - Primer-themed, official GitHub icons.

## Quickstart

**1. Install the skill**:

```sh
npx skills add jongio/skills --skill create-canvas-app
```

**2. Reload skills** - run `/skills reload`, or start a new session.

**3. Ask Copilot to build a canvas:**

```text
/create-canvas-app build a kanban board canvas with todo / doing / done columns
```

![Invoking the skill from the Copilot composer: "/create-canvas-app customized stock ticker".](docs/invoke.png)

That's it. The agent loads the skill, stamps a working canvas with the kit (live
shared state, durable storage, Primer theming, official GitHub icons), shapes it
to your request, and validates it visually before handing it back.

> No agent? Stamp one yourself in one command - see
> [Build without the agent](#build-without-the-agent).

## What you get

- **Live shared state** - the agent and the user act on the same state through
  the same action handlers; updates fan out to every open panel over SSE.
- **No keystroke loss** - Preact diffs the DOM, so live pushes never clobber
  focus or half-typed input (the #1 bug in hand-rolled `innerHTML` canvases).
- **Durable per-user storage** - state persists under
  `$COPILOT_HOME/extensions/<name>/artifacts/<domain>.json`.
- **Shared multiplayer storage (optional)** - `githubStore` backs the board with a
  file in a private repo, so collaborators edit one live document and see each
  other's changes within seconds (poll + adopt); GitHub handles access control.
- **Primer theming** - `ck-*` classes mapped to the host theme tokens with
  light/dark fallbacks and `--status-bar-color` for seamless panel header tinting.
- **Official GitHub icons** - the exact Lucide set the Copilot App ships
  (`lucide-react@1.52.0`), vendored and byte-identical.
- **Lazy activation (`extension.json`)** - project and user canvases stay
  dormant until opened, avoiding idle Node processes across sessions.
- **Host AI in a handler** - call the Copilot app's own model from an action with
  `ctx.ai(question)` (silent, no keys, no history) or hand work to the main agent
  with `ctx.askAgent(prompt)`. No API keys, no model picker, no external `fetch`.
- **Deep links into the Copilot App** - build a validated `ghapp://` URL (open a
  session, jump to a surface) with the kit's deep-link builders and render it as a
  `target="_blank"` link; the canvas webview routes it into the app's
  confirmation-gated deeplink pipeline. No OS launcher, no IPC, no SDK.
- **A generator** - `node scripts/new-canvas.mjs <name>` stamps a working canvas
  (`--template data` for a fetch + auto-refresh canvas, `--template ai` for a
  host-AI canvas) with its own smoke test.
- **Tests** - a standalone HTTP harness, a kit byte-parity check, a generator test, a
  kit-sync/freshness tooling check, and a Lucide re-vendor determinism test.

## Use it

Once installed, invoke the skill by name and describe the canvas you want:

```text
/create-canvas-app make a canvas that tracks release readiness checklist items
```

```text
/create-canvas-app a canvas to review and triage incoming webhook events
```

You don't have to name the skill explicitly - the agent routes to it whenever you
ask to "create / scaffold / build a canvas." Invoking `/create-canvas-app` just
guarantees it.

## Install options

The Quickstart installs globally. Other ways:

```sh
# Into the current project (.agents/skills/create-canvas-app/):
npx skills add jongio/skills --skill create-canvas-app

# Pin to a branch or tag:
npx skills add jongio/skills#main --skill create-canvas-app
```

Uses the [`vercel-labs/skills`](https://github.com/vercel-labs/skills) CLI
(`skills.sh`) - note the binary is **`skills`** (plural). This skill lives in the
[`jongio/skills`](https://github.com/jongio/skills) monorepo at
`skills/create-canvas-app/`; the bundled `kit/`, `reference/`, and `test/`
directories are copied in with it.

**Copilot plugin marketplace** &mdash; install through Copilot's native plugin
system. Add the [`jongio/skills`](https://github.com/jongio/skills) repo as a
marketplace once, then install this skill from it:

```sh
copilot plugin marketplace add jongio/skills
copilot plugin install create-canvas-app@jongio-skills
```

In the Copilot app: **Settings &rarr; Plugins &rarr; Install &#9662; &rarr; Add marketplace**,
enter `jongio/skills`, then click **Install** on `create-canvas-app`. The
[root README](../../README.md#add-as-a-marketplace-or-install-as-a-plugin) has a
screenshot walkthrough. Or install every skill at once with
`copilot plugin install jongio/skills`.

**Manual install** - copy this whole folder to
`$COPILOT_HOME/skills/create-canvas-app/` (`~/.copilot/skills/create-canvas-app/`
by default).

After any install, reload skills with `/skills reload` or a new session.

## Static minimal path

For read-only or near-static content, use the runtime's vanilla canvas scaffold
(`extensions_manage scaffold kind:canvas`) and keep its HTML in the single
extension module. Do not add `canvas-kit/`. If the canvas later needs inputs,
shared state, agent actions, or live updates, regenerate it from one of the
interactive Preact templates below and port the static markup into `web/app.mjs`.
Do not grow the one-file scaffold into a hand-rolled interactive runtime.

## Build without the agent

Prefer to drive it yourself? The generator stamps the same working canvas the
skill uses:

```sh
# A working list canvas, kit copied in for you:
node scripts/new-canvas.mjs my-board --title "My Board" --dir .github/extensions/my-board

# An external-data canvas (fetch + refresh + visibility-gated auto-refresh):
node scripts/new-canvas.mjs market-feed --template data --dir .github/extensions/market-feed

# A host-AI canvas (silent ctx.ai generation + ctx.askAgent handoff):
node scripts/new-canvas.mjs ai-helper --template ai --dir .github/extensions/ai-helper
```

Reload extensions, then open the canvas (`canvasId: "my-board"`). It works out of
the box: add, toggle, and remove items, live, shared between you and the agent.
Each stamped canvas ships a `test/smoke.test.mjs` - run `node test/smoke.test.mjs`
from the canvas folder to prove its actions over real HTTP.

Generated templates contain only their required kit modules and exact icon
subset. The complete generated output is budgeted at 130,000 bytes for `list`,
145,000 bytes for `data`, and 140,000 bytes for `ai`; generation fails with the
actual and allowed byte counts if a template grows past its budget.

Target any extension scope with `--dir`: `.github/extensions/<name>` (in-repo,
committed), `$COPILOT_HOME/extensions/<name>` (personal, local to you), or
`$COPILOT_HOME/session-state/<sessionId>/extensions/<name>` (current session only -
a throwaway canvas that disappears with the session).

Then make it yours:

1. **`canvas.mjs`** - edit `createInitialState`, the action handlers, and
   `statusLine`. This file is SDK-free and holds all your logic.
2. **`web/app.mjs`** - render the shared state with Preact + htm; call
   `invoke("<action>", input)` from buttons. Keep draft inputs in `useState`.
3. **`web/index.html`** - the shell; links `/kit/theme.css` and `./app.mjs`.
4. **`extension.mjs`** - the only SDK adapter; you rarely touch it.

See **`SKILL.md`** for the full authoring contract and **`reference/decision-log/`**
for a complete worked example.

### Kit synchronization and upgrades

`canvas-kit/.kit-features.json` deterministically lists the selected canonical
files and icon names. Running `node scripts/sync-kit.mjs <extension-dir>` reads
that manifest, regenerates the exact subset, and prunes stale files.
`check-kit-freshness.mjs` validates the same selection offline.

Older generated canvases have no feature manifest. Synchronizing them continues
to copy the full kit so an upgrade cannot silently remove a module they use. To
adopt a smaller scoped kit, generate the matching built-in template and port the
app-specific `canvas.mjs` and `web/` changes into the new extension.

## Ship it

Built a canvas you want to keep and reuse? Drop the folder into
[`jongio/copilot-extensions`](https://github.com/jongio/copilot-extensions) - a
collection of finished, installable canvases. From there you (or anyone with
access) install one in-app by asking the agent: *"install the stock-ticker canvas
from jongio/copilot-extensions/extensions/stock-ticker."* No clone, no build.

## Layout

```text
SKILL.md                      The Copilot skill (authoring contract + workflow)
kit/                          The canonical kit - copy into your extension as canvas-kit/
  core-client.mjs             Core browser runtime used by scoped templates
  client.mjs                  Backward-compatible full-kit barrel with optional exports
  server.mjs                  SDK-free runtime: /state, /events (SSE), /action, static, inputSchema/stateSchema validation, optional shared-state sync
  storage.mjs                 Durable JSON store - userStore / sessionStore / workspaceStore (atomic, concurrency-safe writes)
  github-store.mjs            Shared repo-backed store - githubStore (multi-writer via the GitHub Contents API; poll + optimistic-lock)
  validate.mjs                Dependency-free JSON-Schema-subset validator (enforces action inputSchema + stateSchema)
  net.mjs                     Server-side egress guard: assertPublicUrl / isBlockedAddress / safeFetch (SSRF-safe fetch + timeout)
  format.mjs                  nid + relativeTime / compactNumber / percent helpers
  deeplinks.mjs               Copilot App deep-link builders (ghapp://) + safe URL / prompt helpers
  theme.css                   Primer-token styling (ck-* classes + --status-bar-color)
  icons.mjs                   Lucide Icon component + helpers
  version.mjs                 KIT_VERSION stamp - sync + freshness tooling
  vendor/                     Vendored Preact+htm and the Lucide glyph data
reference/kit-demo/           All-features interactive demo & self-verification canvas
                              (also loaded lazily in this repo via .github/extensions/kit-demo/)
reference/decision-log/       Complete working canvas in the real installed shape
                              (lazy extension.json, scoped canvas-kit, host AI, and
                              every ghapp:// deep-link builder)
references/advanced-patterns.md  Host AI, deep links, githubStore, env vars, Dev Mode, limits
references/deeplinks.md       Deep-link schema reference (routes, params, validation)
scripts/
  new-canvas.mjs              Generator - stamp a new canvas (--template list|data|ai [--eager])
  templates/                  Modular template definitions for new-canvas.mjs
  kit-features.mjs            Strict feature manifest, icon subset, and size-budget helpers
  sync-kit.mjs                Sync a manifest subset or a legacy full kit, then stamp the version
  check-kit-freshness.mjs     Offline drift gate for scoped and full vendored kits
  vendor-lucide.mjs           Rebuild kit/vendor/lucide.mjs from a pinned lucide-react release
test/
  http.test.mjs               Boots the runtime over real HTTP and checks the contract
  kit-demo.test.mjs           End-to-end verification of the all-features kit-demo canvas and lazy loader
  client.test.mjs             Unit-tests the DOM-free client transport (connectCanvas): /state, SSE, invoke
  kit-parity.test.mjs         Asserts freshness across all in-repo vendored kit consumers
  deeplinks.test.mjs          Checks the ghapp:// builders: validation, encoding, injection resistance
  generator.test.mjs          Stamps the list/data/ai templates, runs their smoke tests, checks the kit API
  tooling.test.mjs            Exercises the version stamp, sync-kit, and the freshness drift gate
  vendor-lucide.test.mjs      Checks the Lucide vendoring generator (sorting, key-strip, determinism)
  kit-runtime.test.mjs        Checks input/state schema validation, CSP, net.mjs SSRF guard, storage, githubStore, and sync loop
  fixtures.test.mjs           Validates eval spec guard invariants
```

## Run the tests

```sh
npm test
```

No dependencies to install - everything is vendored. Node 18+ (developed on 24).
`npm test` runs all ten test files with `node --test`.

## License

MIT - see [LICENSE](./LICENSE).
