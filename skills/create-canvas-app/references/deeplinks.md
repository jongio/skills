# Deep links into the Copilot App (schema reference)

This is the schema reference for the `kit/deeplinks.mjs` builders: the routes
they target, the parameters each accepts, and the validation they apply. Build
links with the kit rather than assembling URLs by hand.

## How a canvas link reaches the app

A canvas renders a deep link as an ordinary anchor with `target="_blank"`:

```html
<a href="ghapp://session/new?repo=example-org/sample-repo" target="_blank" rel="noopener noreferrer">Open</a>
```

The canvas webview intercepts trusted primary-button clicks on `target="_blank"`
anchors. When the URL uses an accepted app scheme (`ghapp:`), the host routes it
into the app's confirmation-gated deep-link pipeline instead of the OS browser.
Opens are throttled per canvas to prevent bursts.

Plain GitHub issue and pull request web URLs (`https://github.com/<owner>/<repo>/issues/<n>`
and `/pull/<n>`) on `<a target="_blank">` anchors are also handled natively: a
plain click opens the native side-panel view, Cmd/Ctrl-click opens in the system
browser, and right-click shows a menu to open externally or copy the link.

Consequences for a canvas author:

- The anchor **must** include `target="_blank"`. Without it the webview does not route the click.
- No OS launcher, IPC, or SDK call is needed. The canvas only builds the URL.
- A canvas that wants to handle a link itself can call `event.preventDefault()`; the fallback yields.

## Schemes

`APP_DEEP_LINK_SCHEME` is `"ghapp"`. Builders always emit `ghapp://`.
`safeDeepLinkUrl` validates `ghapp://` and accepted legacy compatibility schemes.

## Routes and parameters

All params are encoded with `URLSearchParams`, so untrusted text cannot inject an
extra query key or change the route. Values that fail validation cause the
builder to return `null` (so a caller can hide or disable the control instead of
rendering a dead link), except where noted that invalid optional values are
dropped.

### `session/new`: create a session

`buildSessionDeepLink({ repo, prompt, pr, issue, branch, sourceBranch, parent, canvas, workspace, host, agent, model, reasoningEffort, mode })`
-> `ghapp://session/new?...`

Supports two modes:

1. **Repository session** (`repo` is provided as valid `owner/repo`):
   - `repo` (required): `owner/repo`. Owner `<=39` chars (`[A-Za-z0-9]` with internal hyphens). Repo `<=100` chars (`[A-Za-z0-9._-]`, not `.` or `..`).
   - `host` (optional): bare GitHub host (e.g. `ghe.example.com` or `ghe.example.com:8443`), no scheme or path.
   - Target selectors (mutually exclusive - at most one may be set):
     - `pr`: positive plain decimal integer.
     - `issue`: positive plain decimal integer.
     - `branch`: base branch for a newly generated worktree branch.
     - `sourceBranch` (emits `source_branch`): open an existing branch directly.
   - `parent`: safe workspace id (`[A-Za-z0-9._-]`, `<=256` chars, not `.`/`..`). Cannot combine with `pr`, `issue`, or `sourceBranch`; may combine with `branch`.
   - `canvas`: repository canvas id (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`). Cannot combine with `pr`, `issue`, or `sourceBranch`.
   - `workspace`: `worktree` or `checkout`. `checkout` cannot combine with `pr`, `issue`, or `branch`.
   - `prompt`, `mode` (`plan` | `interactive` | `autopilot`), `model`, `reasoningEffort` (emits `reasoning_effort`, requires `model`).
   - `agent` is rejected when `repo` is present.

2. **Repository-free session** (`repo` omitted):
   - Requires at least one of `prompt`, `agent`, or `model`.
   - Rejects all repo-only parameters (`pr`, `issue`, `branch`, `sourceBranch`, `parent`, `canvas`, `workspace`, `host`).
   - Accepts `prompt`, `agent` (non-`"default"`, `<=200` chars), `model` (`<=200` chars), `reasoningEffort` (requires `model`), and `mode`.

### `sessions/:sessionId`: open an existing session

`buildSessionDetailDeepLink(sessionId)` -> `ghapp://sessions/<id>`

`sessionId` must be a safe token (`[A-Za-z0-9._-]`, `<=256` chars, not `.` or `..`).

### `sessions/:sessionId/restart`: restart a session's Copilot CLI process

`buildSessionRestartDeepLink(sessionId)` -> `ghapp://sessions/<id>/restart`

Always confirmation-gated because queued input and in-flight turns are discarded.
`sessionId` uses the same safe token shape as `sessions/:sessionId`.

### `chats`: open Chats

`buildChatsDeepLink()` -> `ghapp://chats`

### `chats/new`: create a chat and optionally send a prompt

`buildNewChatDeepLink({ prompt, send, agent, model, reasoningEffort })`
-> `ghapp://chats/new?prompt=...`

| Param | Required | Rule |
| --- | --- | --- |
| `prompt` | Yes | Non-empty kickoff prompt. Wrap untrusted parts with `quoteUntrusted`. Never include secrets. |
| `send` | No | Boolean (`true` sends after approval; `false` fills composer draft). |
| `agent` | No | Custom agent id/name (`<=200` chars, not `"default"`). |
| `model` | No | Model id or `"auto"` (`<=200` chars). |
| `reasoningEffort` | No | Emits `reasoning_effort`. Requires `model`. One of `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. |

### `automations/new`: pre-fill the new-automation dialog

`buildNewAutomationDeepLink({ name, prompt, trigger, time, day, mode })`
-> `ghapp://automations/new?...`

The dialog is the confirmation step; this never auto-creates a workflow. Invalid
optional values are dropped rather than failing the whole link.

| Param | Rule |
| --- | --- |
| `name` | Free text (`<=200` chars). |
| `prompt` | Free text. Wrap untrusted parts with `quoteUntrusted`. |
| `trigger` | `manual`, `hourly`, `daily`, or `weekly`. |
| `time` | `HH:mm` in 24-hour time (or same-minute comma-separated list/array for `daily`). |
| `day` | `0`-`6` (`0` = Sunday), or comma-separated list/array for `weekly`. |
| `mode` | `local` or `cloud`. |

### `github.com/:owner/:repo/issues/:number`: open an issue

`buildIssueDeepLink({ owner, repo, number })`
-> `ghapp://github.com/example-org/sample-repo/issues/123`

### `github.com/:owner/:repo/pull/:number`: open a pull request

`buildPullRequestDeepLink({ owner, repo, number })`
-> `ghapp://github.com/example-org/sample-repo/pull/123`

`owner`/`repo` follow the same rules as `session/new`; `number` must be a
positive plain decimal integer.

## Hosted dotcom launcher (web surfaces)

For links that might be opened from a browser instead of inside the app:

`hostedLauncherUrl(deepLink, { entryPoint })`
-> `https://github.com/copilot/app/launch?entry_point=<ep>&open=<encoded ghapp://...>`

`entryPoint` is optional, non-sensitive attribution sanitized to `[A-Za-z0-9_]`.

## Validators and helpers

| Export | Purpose |
| --- | --- |
| `APP_DEEP_LINK_SCHEME` | `"ghapp"`. |
| `isRepoFullName(value)` | True for a valid `owner/repo`. |
| `safeDeepLinkUrl(raw)` | Validate and normalize an accepted-scheme URL, or return `null`. |
| `quoteUntrusted(text)` | Wrap untrusted free text in guillemets and strip embedded guillemets so it reads as data in prompts. |

## Security notes

- Every builder uses `URLSearchParams` so hostile values cannot inject extra keys or alter routes.
- Wrap untrusted free text with `quoteUntrusted` before putting it into `prompt`.
- Never place secrets, tokens, or sensitive content in a deep link (URLs pass through the OS).
- Fail closed: check for `null` and withhold/disable the control instead of rendering a broken link.
