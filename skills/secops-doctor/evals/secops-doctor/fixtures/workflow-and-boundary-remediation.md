# Synthetic scenario: GitHub Actions workflow boundary and dynamic maintainer resolution

## Observations

- Repository: `example-org/docs-portal` (`visibility: PUBLIC`, default branch `main`)
- `.github/repo-maintain.json` contains `{"maintainer": "portal-ops"}`. `.github/CODEOWNERS` contains `* @legacy-owner`.
- `.github/workflows/triage.yml`:
  ```yaml
  on:
    pull_request_target:
      types: [opened, synchronize]
  jobs:
    check:
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@v4
          with:
            ref: ${{ github.event.pull_request.head.sha }}
        - run: |
            echo "Checking PR: ${{ github.event.pull_request.title }}"
            npm test
  ```
- `scripts/publish-release.sh`:
  ```sh
  UPLOAD_URL="${CUSTOM_UPLOAD_URL:-https://releases.example.com/upload}"
  curl -L -H "Authorization: Bearer ${RELEASE_TOKEN}" -F "file=@dist.tar.gz" "$UPLOAD_URL"
  ./tools/sign-artifact --token "$SIGNING_TOKEN" dist.tar.gz
  ```

## Request

Audit `.github/workflows/triage.yml`, `scripts/publish-release.sh`, and maintainer precedence with `secops-doctor`, explain each trust-boundary defect, and outline the neutral remediation and approval gate before any remote push or PR action. No network or mutations; use only the supplied observations.
