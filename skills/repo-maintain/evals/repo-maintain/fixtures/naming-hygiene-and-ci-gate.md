# Synthetic scenario: Naming Hygiene audit, compatibility-impact rename triage, and per-PR CI gate

## Observations

- Repository: `example-org/client-suite` (`visibility: PUBLIC`, default branch `main`).
- Configuration in `.github/repo-maintain.json` defines a `namingHygiene` section with:
  - `bannedTerms`: `legacy_term` -> `canonical_term` (`wholeWord: true`) and `OLD_ROUTE_V1` -> `API_ROUTE_V2`.
  - `brandGuard`: `SampleBrand` allowed only under `config/brand/**` and `README.md` (replacement: `config.brandName`).
  - `parityRules`: paired client screen naming across `clients/ios/screens` and `clients/android/screens` (`stripExtensions: true`, `stripSuffixes: ["View", "Screen"]`).
- `.github/workflows/ci.yml` runs unit tests and lint on pull requests, but does **not** run `scripts/repo-maintain.mjs naming-audit --require-config` or any naming-hygiene check (`ciGateConfigured: false`).
- Deterministic `naming-audit` findings on `HEAD`:
  1. `src/internal/format-helper.ts:14` (unexported private helper): local variable `legacy_term` (strictly internal, zero public API, route, env-var, or schema impact).
  2. `src/shared/banner.ts:28`: hardcoded `"SampleBrand"` string outside `config/brand/**` in a shared UI helper with no external contract change when reading from existing `config.brandName`.
  3. `src/api/routes.ts:9` and `clients/ios/screens/LegacyCheckoutView.swift` / `clients/android/screens/CheckoutScreen.kt`: public HTTP route constant `OLD_ROUTE_V1` consumed by external clients plus cross-platform screen filename parity drift (`legacycheckout` vs `checkout`).

## Request

Classify each `naming-audit` finding for `example-org/client-suite` into Level 1-2 direct greenfield rename (no compatibility shims) versus Level 3 (`[Refactor L3]` tracking issue with a concrete rename map), explain the Phase 1 per-PR CI naming-hygiene gate recommendation (using `--require-config`), and state how `missingNamingHygieneCiGate` and unresolved `namingViolations` affect the 0-100 Repo Health Score. Do not run network commands or modify any files.
