# Triage setup

Only after enabling Triage, ask for these advanced settings per issue repo:

| Key | Choices and default |
|---|---|
| `excluded`, `excludedLabels` | Skip repo (`false`) or exact labels (`[]`). |
| `mode` | `ask` (default), `notify-only`, or `auto-go`. |
| `dispatch`, `assignment` | Independent `off` (default) or `on`. Assignment always needs separate confirmation. |
| `routes` | First exact `area` or `label` match wins. Each route proposes `targetRepo` and `owner`; `preapproved: true` opts that specific route into auto-go. Default `[]`. |

Use attached targets, confirmed area mappings and eligible owners only.
Without a match, propose the issue repo if attached and no pre-approval.
Ask separately for an optional supported schedule, default `off`.
Persist the confirmed configuration in `project_config.triage_policy_json`:

```json
{"enabled":true,"schedule":"off","repos":{"example-org/sample-repo":{"mode":"ask","dispatch":"off","assignment":"off","routes":[{"label":"area: docs","targetRepo":"example-org/sample-repo","owner":"sample-maintainer","preapproved":false}]}}}
```

1. **Preview first.** Show a bounded recent open-issue sample: links, titles, authors, owners, proposed routes and decisions,
   rationale, exclusions, and incomplete evidence. Use only the duplicate and existing-fix evidence criteria from
   Backlog Groom. Do not invoke its full workflow. Report the scope and cap.
   No decision records, GitHub writes, sessions, or schedules during preview. Confirm the preview and policy before saving.
2. **Reuse one Triage child.** Reconcile `triage_session_id` with live sessions before creating; save the ID. Create it idle.
   Use the following monitor instructions for manual runs and the automation prompt, with the confirmed repo scope:
   scan for new/changed issues and forward bounded batches of canonical GitHub issue IDs, refs and read-only evidence
   to Queue as `TRIAGE-OBSERVE`. Include a scan-complete handoff even if empty so Queue can check due deferrals; stay
   quiet to the user when empty. Never ask, mutate GitHub, queue work or launch workers. Board audits stay independent.
3. **Schedule only with explicit confirmation.** Attach it to the same child and save `triage_automation_id`. Run no immediate
   scan. When disabling, save `enabled: false` before clearing only the Triage schedule. Keep the child and decisions.
   A schedule of `off` clears the schedule without disabling manual scans. Reconcile uncertain
   mutations before retry. Without persistent coordinator SQLite or coordinated sessions, offer preview only; without worktree
   launch capability, omit worker actions. Leave ordinary Queue and its JSON fallback unchanged.
