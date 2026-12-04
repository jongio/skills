# Canvas Kit Demo & Verifier (`kit-demo`)

An all-features demo and self-verification canvas built on the Canvas Kit.

## Covered features

- **Lazy activation (`extension.json`)** - stays dormant until first opened or invoked.
- **Modern SDK adapter (`extension.mjs`)** - `@microsoft/copilot-sdk/extension`, `canvases: { definitions }`, `ready` barrier, `checkSession`, `SIGTERM`/`SIGINT` cleanup, `ctx.ai`, and `ctx.askAgent`.
- **Loopback security & runtime (`server.mjs`, `validate.mjs`)** - `requireCapability: true`, strict default CSP, `Host`/`Origin`/`Sec-Fetch-Site` guards, `pushOnRetarget`, `inputSchema`, and `stateSchema` rollback.
- **Live SSE & focus safety (`core-client.mjs`)** - Preact DOM diffing, live tick counter, input focus preservation box, visibility-gated `pollWhileVisible`, and formatters (`nid`, `relativeTime`, `compactNumber`, `percent`).
- **Egress & storage (`net.mjs`, `storage.mjs`, `github-store.mjs`)** - `isBlockedAddress` / `assertPublicUrl` / `safeFetch`, `userStore`, `sessionStore`, `workspaceStore`, and offline `githubStore` validation.
- **Deep links (`deeplinks.mjs`)** - repo-backed and repo-free `session/new`, `chats/new`, `automations/new`, issues, PRs, session detail/restart, and `hostedLauncherUrl`.
- **Theme & icons (`theme.css`, `icons.mjs`)** - Primer tokens, `--status-bar-color`, all `ck-*` primitives, and scoped Lucide `1.52.0` icons (including alias resolution).

## Open in this repository

`.github/extensions/kit-demo/` exposes this canvas as a dormant project extension:

1. Run `extensions_reload`.
2. Open with `open_canvas({ canvasId: "kit-demo", instanceId: "kit-demo-1" })`.
3. Switch to the **Verify** tab and click **Run All Checks**, or invoke `run_self_checks` from the agent.
