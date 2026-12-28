# Coordinator check

`project_config.coordinator_check` defaults to `15m`: the check runs whenever work is queued or running, independent of
Architect and Triage. Only an explicit `off` disables it. Configuration alone never launches work. Keep
`/queue status` read-only.

1. On setup, intake and reconciliation, read preferences and `get_session_automation` before `save_session_automation`.
   Create only when the setting is `15m`, work can advance and no check exists. Skip unchanged schedules.
   Reuse one check on this coordinator (`interval: "minutes"`, `every_minutes: 15`). For a persistent Project
   create with `inline: true`; never spawn a monitor or revive `manager_sweep`. An ordinary session has one
   slot: never replace another schedule. If unsupported or ambiguous, report once and use natural wakes.
2. Save owner, returned ID and exact prompt in `project_config`. Before updating or clearing, match all three live;
   address Project changes by exact `automation_id` and ordinary changes on this session. Leave mismatches and
   duplicates untouched. Re-read after writes; never retry uncertain creation blindly.
3. Use this prompt:

   > Load Queue and references/check.md. If the previous check is still running, skip this one. Stop if disabled.
   > Reconcile live workers and queue once. Follow decision and archive rules, recover only verified unintended
   > stalls in place, refill eligible slots under both limits, advance only authorized releases and refresh the
   > existing board without opening it. Respect active jobs, manual pauses, holds and approvals. Stay silent if
   > unchanged.

4. Overlap: a tick that finds an earlier check still running skips; it never queues behind it.
5. When only external or user waits, pauses or terminal rows remain, clear only the verified check (`clear: true`)
   and keep `15m` so new work restarts it. On explicit opt-out persist `off` first, then clear the verified check
   even during active work; never restart without new consent.
