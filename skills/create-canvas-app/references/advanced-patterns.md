## Host AI - call the model from an action handler

Canvases can use the **host's** AI model - the same model + auth the Copilot app is
already running - with **no API keys, no model picker, no external `fetch`**. Action
handlers get two capabilities on their context, wired once in `extension.mjs` (the
only SDK file) and exposed by the kit:

- **`ai(question) → Promise<string>`** - a **silent** model query. No tools, and it
  is **not** added to the conversation history. This is the primitive for
  canvas-internal AI: summarize, suggest, rewrite, classify, extract. It runs
  against the **ambient conversation context**, so write self-contained,
  function-style prompts and pin the output shape - otherwise the live chat can
  bleed into the answer.

  ```js
  ai_suggest: {
    inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"], additionalProperties: false },
    handler: async ({ state, set, input, ai }) => {
      const text = (await ai(
        `You are an idea generator. Output ONLY one concise to-do (max 8 words) ` +
        `about "${input.topic}". No quotes, no numbering, no extra text.`
      )).trim().split("\n")[0];
      set({ ...state, items: [{ id: nid(), text }, ...state.items] });
      return { text };
    },
  },
  ```

- **`askAgent(prompt)`** - hand a prompt to the **main agent** in the user's
  conversation. It is **visible in chat** and **tool-capable**. Use it for
  "act in the repo / drive the agent" controls (e.g. an *Apply changes* button),
  **not** for silent text generation - that's `ai`.

Under the hood `ai` is the host's `ephemeralQuery` (a transient, no-tools,
no-history model call, e2e-tested in the Copilot SDK) and `askAgent` is a normal
session message. Both reach the host's selected model + auth.

**Why not a sub-session?** Creating an isolated `client.createSession()` from inside
an extension **hangs** - the host doesn't service a child-created session - so the
kit does not offer it. `ai` (ephemeralQuery) is the supported silent path.

**Footguns:**

- `ai()` sees the live conversation. Treat it as ambient context; for a pure
  transform, frame the prompt as a function and say "Output ONLY …".
- `ai()` throws `ai_unavailable` when the canvas runs outside the Copilot host
  (e.g. a standalone smoke test). Call it from an **action** (button- or
  agent-invoked), never from `createInitialState`/`open`.
- Don't block the panel on a slow `ai()` - `await` it in the handler, write the
  result into state, and let SSE push the update, exactly like the data-fetch shape.

Stamp this whole shape - an `ask_ai` handler (silent `ctx.ai`), a `hand_to_agent`
handler (`ctx.askAgent`), model errors captured into state, and an offline smoke
test that wires a stub host - with `node scripts/new-canvas.mjs <name> --template ai`.

## Deep links: open a session in the Copilot App

A canvas often needs to push work OUT to the host app: open a new session on a
repo (or a repo-free session), jump to Chats, or pre-fill an automation. Build a
validated `ghapp://` URL with the kit and render it as an ordinary anchor.

**How it reaches the app.** The canvas webview intercepts a trusted click on an
`<a target="_blank" href="ghapp://...">` and routes it into the app's
confirmation-gated deep-link pipeline. A canvas only builds the URL (no OS
launcher, no IPC, no SDK). The `target="_blank"` attribute is required. Plain
`https://github.com/<owner>/<repo>/issues/<n>` and `/pull/<n>` links with
`target="_blank"` also open natively in-app (Cmd/Ctrl-click or right-click opens
externally or copies the link).

**Build links with the kit, never by hand.** Import from `/kit/deeplinks.mjs` in
the view (or `/kit/client.mjs` for legacy full-kit views) and from
`./canvas-kit/deeplinks.mjs` in SDK-free `canvas.mjs`:

```js
import { buildSessionDeepLink, quoteUntrusted } from "/kit/deeplinks.mjs";

const href = buildSessionDeepLink({
  repo: "example-org/sample-repo",                 // optional for repo-free sessions
  prompt: `Work on ${quoteUntrusted(item.title)}`, // wrap untrusted text
  mode: "interactive",                             // plan | interactive | autopilot
  // pr: 42                   -> a PR number (excludes issue / branch / sourceBranch)
  // issue: 12                -> an issue number (excludes pr / branch / sourceBranch / parent / canvas)
  // branch: "main"           -> base ref for a NEW worktree branch
  // sourceBranch: "feat/x"   -> open an EXISTING branch directly
  // parent: "abc-123"        -> nest under an existing session
  // canvas: "my-canvas"      -> open a repo canvas after checkout
  // workspace: "worktree"    -> worktree | checkout
  // host: "ghe.example.com"  -> bare GitHub host
  // model: "auto"            -> model id or "auto" (optional reasoningEffort)
});

href && html`<a class="ck-btn ck-btn-sm" href=${href} target="_blank" rel="noopener noreferrer">
  <${Icon} name="rocket" size=${14} />Open in session
</a>`;
```

**The full builder set** (each validates its input and returns a normalized
`ghapp://` URL, or `null` on bad input):

- `buildSessionDeepLink({ repo, prompt, pr, issue, branch, sourceBranch, parent, canvas, workspace, host, agent, model, reasoningEffort, mode })`: `session/new` (repo-backed or repo-free).
- `buildSessionDetailDeepLink(sessionId)` and `buildSessionRestartDeepLink(sessionId)`.
- `buildChatsDeepLink()` and `buildNewChatDeepLink({ prompt, send, agent, model, reasoningEffort })`.
- `buildNewAutomationDeepLink({ name, prompt, trigger, time, day, mode })`.
- `buildIssueDeepLink({ owner, repo, number })` and `buildPullRequestDeepLink({ owner, repo, number })`.

Plus the primitives: `isRepoFullName(s)`, `safeDeepLinkUrl(raw)`,
`quoteUntrusted(text)`, `hostedLauncherUrl(href, { entryPoint })`, and
`APP_DEEP_LINK_SCHEME` (`"ghapp"`).

**Rules:**

- **Never put secrets or sensitive content in a deep-link `prompt`.** The URL is handed to the OS.
- **Always wrap untrusted free text with `quoteUntrusted`** before putting it in a prompt.
- **Guard on `null`.** Hide or disable the control instead of rendering a broken link.
- **Always set `target="_blank"`** on the anchor.

**Full schema.** See `references/deeplinks.md` for every route, parameter rule,
and validation detail. The reference canvas (`reference/decision-log/`) shows
the builders in action.

## Domain strategy - shared board vs personal profile

State is keyed by the domain id `resolveDomainId` returns. Two intents, identical
machinery (`fileFor` sanitizes the id to a filename - copy it verbatim):

- **Shared board** (most canvases): key off a topic the agent and user both name.
  `resolveDomainId: (input) => (input?.domain ? String(input.domain) : "default")`.
  Anyone who opens `domain: "tech"` sees the same board.
- **Personal store**: key off an identity, not a topic.
  `resolveDomainId: (input) => (input?.profile ? String(input.profile) : "default")`,
  with the input schema property named `profile`. Use this for per-learner /
  per-user data that shouldn't bleed across topics.

Pick the noun (`domain` vs `profile`) deliberately - it's the whole contract for
who shares what.

## Sharing canvas state across users (GitHub-backed)

When the user says **"share this canvas state with other users on GitHub"** (or
wants several people to edit the same board), don't invent a sync mechanism and
don't round-trip a gist by hand - gists are single-writer. Back the canvas with a
file in a **private GitHub repo** using the kit's `githubStore`
(`kit/github-store.mjs`): GitHub is both the shared store and the access control
(only repo collaborators can read/write), and there's no server to run.

**Ask the user which repo** to store the data in - a private repo whose
collaborators are the people who should edit the board. It can be different from
wherever they installed the canvas. Then wire the runtime to it:

```js
import { githubStore } from "./canvas-kit/github-store.mjs";
import { userStore } from "./canvas-kit/storage.mjs";

// The user picks the target repo; read it from env so it isn't hardcoded.
const OWNER  = process.env.CANVAS_STATE_OWNER  || "your-org";
const REPO   = process.env.CANVAS_STATE_REPO   || "your-canvas-state-repo";
const BRANCH = process.env.CANVAS_STATE_BRANCH || "main";

const local  = (d) => userStore(EXT_NAME, `${safe(d)}.json`);      // offline mirror/fallback
const remote = (d) => githubStore({ owner: OWNER, repo: REPO, path: `state/${safe(d)}.json`, branch: BRANCH });

createCanvasRuntime({
  // …
  // Read the shared repo; mirror locally and fall back to it if the repo is
  // unreachable or the caller lacks access, so the panel never hard-fails.
  loadState: async (d) => {
    try { const r = await remote(d).load(null); if (r != null) { await local(d).save(r).catch(()=>{}); return r; } }
    catch (e) { console.error("remote load failed, using local:", e.message); }
    return local(d).load(null);
  },
  // Write the shared repo AND keep a local mirror; a transient repo error is
  // logged, not thrown, so an edit still lands locally and reconciles next poll.
  saveState: async (d, state) => {
    await local(d).save(state).catch(()=>{});
    try { await remote(d).save(state); } catch (e) { console.error("remote save failed (kept local):", e.message); }
  },
  // Live pull: poll the repo (cheap ETag 304 when unchanged) so a collaborator's
  // commit shows up here within a few seconds. Only polled while a panel is open.
  syncState: async (d) => { try { return await remote(d).poll(); } catch { return { changed: false }; } },
  syncIntervalMs: 5000,
});
```

Key facts to tell the user and honor in code:

- **Access = repo collaborators.** They add each teammate with **push** access
  (`gh api -X PUT repos/<o>/<r>/collaborators/<user> -f permission=push`); private
  invites must be accepted before they can write.
- **Token & env access:** The Copilot runtime strips sensitive environment
  variables (such as `GITHUB_TOKEN` and `GH_TOKEN`) from extension subprocesses
  by default. Declare `requestedEnvironmentVariables: ["GITHUB_TOKEN"]` on
  `canvasConfig` so `extension.mjs` requests it from `joinSession(...)` (the CLI
  prompts the user once for approval). Otherwise `githubStore` falls back to
  `gh auth token` (needs the `repo` scope), or pass `token` explicitly. The
  token is only ever sent as an `Authorization` header - never logged or written
  to the repo. Note that standalone app-hosted canvases deny
  `extension-env-access`, so keep the local mirror fallback wired.
- **Conflicts:** every write is optimistic-locked by the blob SHA; a colliding
  commit re-reads + retries. Default is last-writer-wins for the whole document -
  pass `merge(remoteState, myState)` to `githubStore` to resolve field-by-field
  (e.g. union a board's items by id) so two people editing different items never
  clobber each other.
- **Untrusted remote:** if you set `config.stateSchema`, it guards **sync-adopted**
  state too - a collaborator's malformed edit (or a hand-edit on github.com) that
  violates the schema is rejected instead of being broadcast to viewers. Define a
  `stateSchema` for any shared board so a bad remote can't corrupt everyone's panel.
- **Distribution:** put the extension folder in that same repo (`extension/`) so a
  collaborator installs the canvas AND gets the live data from one place.

## Patterns & limitations (know these)

- **Bundled catalog.** For curated seed data (courses, presets), ship a separate
  `catalog.mjs`: plain data plus a `buildCourse(...)`-style builder that assigns
  **deterministic positional ids** (`es-u1-l2`) so the same catalog always
  produces the same ids. Keep the bulk data terse with tiny constructor helpers.
- **`statusLine` is computed once, at open.** The panel's status string is set on
  `openInstance` and is **not** re-pushed when an action mutates state, so a
  count in `statusLine` goes stale. Show live counts **inside** the canvas body
  (which re-renders on every SSE push), and treat `statusLine` as an
  open-time-only summary.
- **Rich-payload actions.** Action `inputSchema`s default to
  `additionalProperties: false` on purpose: the schema is the contract the agent
  fills, and a strict schema keeps the model from smuggling in unvalidated/typo'd
  fields - only the properties you declare reach your handler. When the UI
  genuinely needs to hand the handler a whole object (e.g. the article being
  saved) rather than scalar fields, set `additionalProperties: true` on *that*
  action's `inputSchema` and denormalize what you need into durable state in the
  handler. Flip it deliberately, per-action - not as a blanket default.
- **Install layout / SDK resolution.** A shipped extension folder contains
  `copilot-extension.json` (`{ "name", "version": 1 }` for gist sharing),
  `extension.json` (lazy activation manifest for project/user canvases; omit for
  session-scoped or eager extensions), `extension.mjs`, `canvas.mjs`, `web/`,
  and the nested `canvas-kit/`. The kit is plain ESM that Node runs directly -
  **no bundler, no transpile, no build step, no `package.json`** in the
  extension. The host resolves `@microsoft/copilot-sdk/extension` automatically;
  `extension.mjs` is the only file that imports it.
- **Working directory vs session state directory.** In SDK callbacks,
  `ctx.session?.workingDirectory` is the active repository checkout directory,
  whereas `session.workspacePath` is `$COPILOT_HOME/session-state/<sessionId>`.
  Never confuse the two when reading repo files vs storing session scratch data.
- **Standalone app-hosted canvases & failure isolation.** A canvas opened
  standalone from the app's installed-canvas list runs in an isolated control
  runtime with no visible conversation, no `askAgent` destination, and denied
  `extension-env-access`. Keep `ctx.ai`/`ctx.askAgent`/`githubStore` calls
  gracefully guarded. Sibling canvas instances can execute concurrently and
  recover under a fresh `instanceId`, so keep handlers idempotent, use
  functional `set((cur) => ...)`, and never key durable data by `instanceId`.
- **Returning images to the model.** Action handlers may return a
  `ToolResultObject` (with `binaryResultsForLlm`) to pass images and text back
  to the model; any other return value is serialized as JSON text.
- **Debugging with Canvas Dev Mode & Gist sharing limits.** Use the command
  palette's **Enable Canvas Dev Mode** / **Refresh canvas** commands to inspect
  a live canvas in-place. When sharing an extension as a gist, keep each file
  under ~1 MB, total size under ~5 MB, and UTF-8 text only (feature-scoped kit
  manifests keep `vendor/lucide.mjs` tiny).
