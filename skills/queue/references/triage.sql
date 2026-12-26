-- schema
CREATE TABLE IF NOT EXISTS project_triage (
  issue_id TEXT PRIMARY KEY NOT NULL,
  issue_repo TEXT NOT NULL,
  request_token TEXT UNIQUE NOT NULL,
  queue_id TEXT UNIQUE,
  decision TEXT,
  action TEXT,
  origin TEXT CHECK (origin IN ('user','policy')),
  effect_scope TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','decided','deferred','claimed','handled')),
  manual_only INTEGER NOT NULL CHECK (manual_only IN (0,1)),
  reopen_at TEXT,
  reopen_label TEXT
);

-- Count each unresolved launch even if interrupted between claim and queue insertion.
SAVEPOINT refresh_queue_slots;
DROP VIEW IF EXISTS queue_worker_slots;
CREATE VIEW queue_worker_slots AS
SELECT count(*) AS active, coalesce(sum(heavy), 0) AS occupied FROM (
  SELECT heavy FROM project_queue
  WHERE status IN ('in_progress','verifying','integrated','ready_to_merge')
     OR (status = 'blocked' AND owner_session_id <> '')
  UNION ALL
  SELECT coalesce(q.heavy, json_extract(t.effect_scope, '$.heavy'), 1)
  FROM project_triage AS t LEFT JOIN project_queue AS q ON q.id = t.queue_id
  WHERE t.state = 'claimed' AND t.action IN ('go','investigate')
    AND (q.id IS NULL OR (q.status = 'blocked' AND coalesce(q.owner_session_id, '') = ''))
);
RELEASE refresh_queue_slots;

-- reserve
INSERT INTO project_triage (issue_id, issue_repo, request_token, manual_only)
VALUES (:issue, :repo, :token, :manual_only)
ON CONFLICT (issue_id) DO NOTHING;

-- decide
UPDATE project_triage
SET decision = :decision, action = :action, origin = :origin, effect_scope = :effect_scope,
    state = CASE WHEN :decision = 'defer' THEN 'deferred'
                 WHEN :action = 'none' THEN 'handled' ELSE 'decided' END,
    queue_id = CASE WHEN :action IN ('go','investigate') THEN 'Q-T-' || request_token END,
    reopen_at = :reopen_at, reopen_label = :reopen_label
WHERE issue_id = :issue AND request_token = :token AND state = 'pending'
  AND ((:decision IN ('go','investigate','assign') AND :action = :decision)
       OR (:decision = 'custom' AND :action IN ('go','investigate','assign','none'))
       OR (:decision IN ('defer','notice') AND :action = 'none'))
  AND (:action = 'none' OR json_type(:effect_scope) = 'object')
  AND (:origin = 'user' OR (:origin = 'policy' AND :decision IN ('go','notice')))
  AND ((:reopen_at IS NULL AND :reopen_label IS NULL)
       OR (:decision = 'defer' AND (:reopen_at IS NULL OR :reopen_label IS NULL)));

-- claim
UPDATE project_triage SET state = 'claimed'
WHERE issue_id = :issue AND request_token = :token AND issue_repo = :repo
  AND state = 'decided' AND manual_only = 0 AND :authorized = 1
  AND EXISTS (
    SELECT 1
    FROM project_config AS config, json_each(json_extract(config.value, '$.repos')) AS repo
    WHERE config.key = 'triage_policy_json' AND config.value = :policy AND repo.key = :repo
      AND json_type(config.value, '$.enabled') = 'true'
      AND coalesce(json_type(repo.value, '$.excluded'), 'false') = 'false'
      AND coalesce(json_extract(repo.value, '$.mode'), 'ask') IN ('ask','auto-go')
      AND (
        (action IN ('go','investigate') AND queue_id IS NOT NULL
          AND (SELECT active FROM queue_worker_slots) <
            coalesce((SELECT CAST(value AS INTEGER) FROM project_config WHERE key = 'max_active_workers'), 4)
          AND (json_extract(effect_scope, '$.heavy') = 0 OR
            (SELECT occupied FROM queue_worker_slots) <
              coalesce((SELECT CAST(value AS INTEGER) FROM project_config WHERE key = 'max_heavy_workers'), 2))
          AND json_extract(repo.value, '$.dispatch') = 'on'
          AND (origin = 'user' OR (
            origin = 'policy' AND decision = 'go' AND action = 'go'
            AND json_extract(repo.value, '$.mode') = 'auto-go'
            AND json_type(effect_scope, '$.evidenceComplete') = 'true'
            AND json_type(effect_scope, '$.straightforward') = 'true'
            AND json_type(effect_scope, '$.existingWork') = 'false'
            AND 1 = (
              SELECT json_type(route.value, '$.preapproved') = 'true'
                     AND json_extract(route.value, '$.targetRepo') = json_extract(effect_scope, '$.targetRepo')
              FROM json_each(repo.value, '$.routes') AS route
              WHERE json_extract(route.value, '$.area') = json_extract(effect_scope, '$.area')
                 OR json_extract(route.value, '$.label') IN (
                   SELECT value FROM json_each(effect_scope, '$.labels')
                 )
              ORDER BY route.key LIMIT 1
            )
          )))
        OR (action = 'assign' AND origin = 'user'
          AND json_extract(repo.value, '$.assignment') = 'on')
      )
  );

-- finish
UPDATE project_triage SET state = 'handled'
WHERE issue_id = :issue AND request_token = :token AND state = 'claimed';

-- heavy_slots
SELECT active, occupied FROM queue_worker_slots;

-- reopen
UPDATE project_triage
SET request_token = :new_token, queue_id = NULL, decision = NULL, action = NULL, origin = NULL, effect_scope = NULL,
    state = 'pending', reopen_at = NULL, reopen_label = NULL,
    manual_only = CASE WHEN :explicit = 1 THEN :manual_only ELSE max(manual_only, :manual_only) END
WHERE issue_id = :issue AND request_token = :token
  AND (
    (state = 'deferred' AND (:explicit = 1 OR julianday(reopen_at) <= julianday(:now)
                            OR reopen_label = :observed_label))
    OR (state IN ('pending','decided') AND :explicit = 1)
    OR (state = 'claimed' AND :explicit = 1 AND :no_effect = 1)
  );
