# CI/CD, Release Scripts & Container Hardening Checks

Load this checklist when auditing GitHub Actions workflows, release or publishing scripts, Dockerfiles, Compose manifests, or IaC definitions.

## 1. GitHub Actions & Workflow Supply Chain

- **Full 40-character commit SHA pinning:** Pin every third-party and `actions/*` `uses:` reference to a full 40-character commit SHA with an inline version comment (`# vX.Y.Z`), and set `persist-credentials: false` on `actions/checkout` unless a subsequent step requires pushing.
- **`pull_request_target` isolation:** Flag `pull_request_target` workflows that check out untrusted fork code (`ref: ${{ github.event.pull_request.head.sha }}`) or run PR build/test scripts with elevated tokens or secrets.
- **Safe `env:` interpolation:** Never interpolate untrusted event context (`${{ github.event.pull_request.title }}`, `issue.title`, `comment.body`, `head_ref`) directly inside `run:` shell commands. Pass untrusted values through step `env:` variables and quote `"$VAR"`.
- **Least-privilege permissions:** Set top-level `permissions: { contents: read }` (or `permissions: {}`) and grant write scopes only on the specific job that requires them. Run `actionlint` and `zizmor` when available.

## 2. Release Scripts & Publishing Pipelines

- **Pinned HTTPS endpoints & redirect safety:** Pin release upload, registry, and webhook base URLs to explicit HTTPS allowlists; reject arbitrary URL overrides from untrusted environment variables or inputs. Disable automatic redirects on credentialed HTTP requests (avoid `curl -L` with auth headers or use explicit redirect verification) so bearer tokens cannot leak to redirected hosts.
- **Secret-flag & trace hygiene:** Never pass tokens, signing keys, or credentials as CLI flags or command-line headers (`--token "$SECRET"`, `-u user:$PASS`, `-H "Authorization: Bearer $TOKEN"`) where they expose in process tables (`ps`/procfs), shell traces (`set -x`), or CI logs. Supply credentials via stdin/config (`curl --config -` / `-K -`), restricted temp files (`chmod 600`), or step-scoped environment variables, and confirm secrets never enter release archives or sourcemaps.

## 3. Containers (`Dockerfile`, `docker-compose.yml`) & IaC

- **Immutable base images & least-privilege runtime:** Pin base images by immutable digest (`image@sha256:...`), configure a non-root `USER`, and prefer read-only root filesystems with dropped Linux capabilities where supported.
- **Secret-free build layers:** Use multi-stage builds and BuildKit secret mounts (`--mount=type=secret`) so registry tokens and credentials never appear in `ARG`, `ENV`, `.npmrc`, or final image layers.
- **Verified artifact downloads:** Replace remote `ADD <url>` instructions with explicit downloads verified against a pinned SHA-256 checksum before extraction.
