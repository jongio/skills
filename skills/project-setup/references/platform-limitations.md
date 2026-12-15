# Remaining Platform Limitations (Copilot App / Runtime)

These workflow reliability boundaries originate in the host application or
agent runtime rather than skill instructions. Document them honestly instead
of layering fragile instruction workarounds on top of them:

1. **Open `ask_user` blocks child notifications:** While the coordinator has an
   unanswered `ask_user` prompt open, incoming child `notify_on_idle` wakeups
   wait until the user responds. *Mitigation in skills:* drain every
   independent autonomous action (completed handoffs, eligible merges,
   dependency unblocks, idle worker resumes, and ready dispatches) before
   calling `ask_user`, and batch related decisions into one prompt.
2. **Detached Persistent Project chats do not auto-load repo instructions:**
   Because a Persistent Project primary has no single repo checkout, host
   context does not automatically inject attached repositories' `AGENTS.md`,
   `CLAUDE.md`, or ADRs. *Mitigation in skills:* store a compact, non-secret
   `repo_standards_digest` in `project_config` and sync it to Project Memory
   during `/project-setup`.
3. **Auto/Fusion model switching across wakeup turns:** Short wakeup notices
   can cause dynamic model routers to swap models mid-Project, losing implicit
   schema familiarity and prompt cache. *Mitigation in skills:* advise pinning
   the coordinator session to one steady model and treat `project-state.mjs
   recover` as the authoritative state loader on any model.
4. **No host-native cross-session question deduplication lock:** A coordinator
   and child worker have separate session contexts and can both invoke
   `ask_user` for the same topic if they do not check shared state first.
   *Mitigation in skills:* pass confirmed config/decisions in worker kickoffs
   and claim single ownership in `project_decisions` before opening or
   relaying a prompt.
5. **Pinned `ask_user` UI cards may omit top-level `message`:** Some host card
   layouts display only each field's `title`, `description`, and `default`
   (rendering `default` as `(Recommended)`). *Mitigation in skills:* require
   self-contained `<repo/task/session>: <decision>` field titles, full
   blocker/impact descriptions, and no passive fallback defaults, verified by
   `validate-ask-user`.
6. **Optional `kickoff.agent` support in host spawn schemas:** Certain host
   configurations omit `kickoff.agent` on `create_session`. *Mitigation in
   skills:* pass `kickoff.agent` when declared and fall back to an explicit
   top-of-prompt skill invocation instruction otherwise.
7. **No host-enforced SQLite compaction hook:** Session SQLite tables are not
   validated or migrated automatically by the runtime after context
   compaction. *Mitigation in skills:* run `project-state.mjs recover` once
   after compaction or restart to validate/migrate to schema v2 atomically.
