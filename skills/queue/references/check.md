# Coordinator check

`project_config.coordinator_check` defaults to `off`. Only explicit opt-in enables `15m`, independent of
Architect and Triage. Configuration alone never launches work. Keep `/queue status` read-only.

1. On setup, intake and reconciliation, read preferences and `get_session_automation` before `save_session_automation`.
   Create only with `15m`, actionable work and verified absence. Skip unchanged schedules.
   Reuse one check on this coordinator (`interval: "minutes"`, `every_minutes: 15`). For a persistent Project
   create with `inline: true`; never spawn a monitor or revive `manager_sweep`. An ordinary session has one
   slot: never replace another schedule. If unsupported or ambiguous, report once and use natural wakes.
2. Save and verify owner, returned ID and exact prompt in `project_config`. Before updating or clearing,
   match all three live; address Project changes by exact `automation_id` and ordinary changes on this session.
   Leave mismatches and duplicates untouched. Re-read after writes; never retry uncertain creation blindly.
   Treat unexplained removal or disabling as a pause, not permission to recreate.
3. Use this prompt:

   > Load Queue and references/check.md. Stop if disabled, unverified or overlapping. Reconcile live workers and queue once.
   > Follow decision and archive rules, recover only verified unintended stalls in place, refill eligible
   > slots under both limits, advance only authorized releases and refresh the existing board without opening it.
   > Respect active jobs, manual pauses, holds and approvals. Apply the stop rules. Stay silent if unchanged.

4. Keep checking while workers run or work can advance. When only external or user waits, pauses or terminal
   rows remain, clear only the verified check (`clear: true`). After confirmed auto-stop forget its ID but keep
   `15m` for new actionable work. On explicit opt-out persist `off` first, then clear the verified check even
   during active work; never restart on intake without new consent.
