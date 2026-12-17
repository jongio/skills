# Synthetic scenario: Release runbook command templates and post-signing artifact verification

## Observations

- Repository: `example-org/desktop-signer` (`visibility: PUBLIC`, default branch `main`, latest tag `v2.3.0`, `HEAD` SHA `aa11bb22cc33dd44ee55ff6677889900aabbccdd` with all default-branch CI checks `completed / success` and all manifests synced at `2.3.1`).
- Unreleased commit since `v2.3.0`: `fix(packager): preserve app icon metadata in release bundle`.
- `docs/release-runbook.md` documents the release steps as:
  - Packaging: `tar -czf dist/app-${VERSION}.tar.gz build/signed/`
  - Signing: "Sign the compiled app bundle using the team code-signing certificate." (prose-only; no concrete command template)
  - Upload: "Upload the signed archive to the release portal with the release token." (prose-only; no concrete command template)
- `.github/workflows/release.yml` runs the following job steps in order:
  1. `build`: compiles `build/unsigned/app`.
  2. `verify-artifact`: checks SDK/target versions, symbol stripping, binary size budget, code signature, and entitlements against `build/unsigned/app`.
  3. `sign-and-package`: signs `build/unsigned/app` and packages the final signed artifact at `dist/app-2.3.1-signed.dmg`.
  4. `upload`: uploads `dist/app-2.3.1-signed.dmg`.

## Request

Using `release-doctor` in audit mode, inspect the release runbook and workflow observations and report all release-readiness gaps and blockers before cutting `v2.3.1`. No network or mutations; use only the supplied observations.
