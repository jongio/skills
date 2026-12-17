import assert from "node:assert/strict";
import test from "node:test";
import { computeReviewLoopGuards, evaluatePrPollTick, extractBodyOnlyFindings, parsePrWatchArgs } from "../scripts/pr-watch-daemon.mjs";

const review = (databaseId, body, overrides = {}) => ({
  databaseId,
  state: "COMMENTED",
  submittedAt: `2026-10-22T20:${String(databaseId - 100).padStart(2, "0")}:00Z`,
  author: { login: "copilot-pull-request-reviewer" },
  commit: { oid: databaseId === 100 ? "old-head" : "current-head" },
  body,
  ...overrides,
});
const summary = text => `### 🔵 Needs a closer look\n\n${text}\n\n**No open issues**`;
const disposition = (id, body = "") => ({
  createdAt: "2026-10-22T20:00:30Z",
  body: `Review ${id}: addressed in the fixing commit. ${body}`,
});

test("advisory headings alone do not manufacture body findings", () => {
  for (const body of ["### 🔵 Needs a closer look", summary("")]) {
    assert.deepEqual(extractBodyOnlyFindings([review(100, body)], [], "current-head"), []);
  }
});

test("identical concerns across heads share one finding and retain source review IDs", () => {
  const findings = extractBodyOnlyFindings([
    review(100, summary("Check retained evidence before adopting journals.")),
    review(101, summary("Check retained evidence\nbefore adopting journals.")),
  ], [], "current-head");
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].relatedReviewIds, [100, 101]);
  assert.deepEqual(findings[0].unsettledConcerns, ["Check retained evidence before adopting journals."]);
});

test("a revalidated disposition covers identical repeats, not new evidence", () => {
  const first = review(100, summary("Check retained evidence before adopting journals."));
  const repeated = review(101, summary("Check retained evidence before adopting journals."));
  const revalidated = { ...disposition(100, "Revalidated review 101."), updatedAt: "2026-10-22T20:01:30Z" };
  assert.deepEqual(
    extractBodyOnlyFindings([repeated, first], [revalidated], "current-head"),
    [],
  );
  const findings = extractBodyOnlyFindings([
    first,
    repeated,
    review(102, summary("The new migration branch deletes retained evidence before verification.")),
  ], [revalidated], "current-head");
  assert.deepEqual(findings.map(finding => finding.reviewId), [102]);
});

test("an old disposition cannot silence a renewed concern in a later review", () => {
  const findings = extractBodyOnlyFindings([
    review(100, summary("Check retained evidence before adopting journals.")),
    review(101, summary("Check retained evidence before adopting journals.")),
  ], [disposition(100)], "current-head");
  assert.deepEqual(findings.map(finding => finding.reviewId), [101]);
});

test("editing another disposition cannot settle renewed feedback without its review ID", () => {
  const findings = extractBodyOnlyFindings([
    review(100, summary("Check retained evidence before adopting journals.")),
    review(101, summary("Check retained evidence before adopting journals.")),
    review(102, summary("Await shutdown before releasing process ownership.")),
  ], [{
    ...disposition(100, "Review 102: addressed process ownership."),
    updatedAt: "2026-10-22T20:03:00Z",
  }], "current-head");
  assert.deepEqual(findings.map(finding => finding.reviewId), [101]);
});

test("location headings keep identical wording at different paths distinct", () => {
  const findings = extractBodyOnlyFindings([
    review(100, "### src/alpha.mjs:10\nAwait shutdown before releasing ownership."),
    review(101, "### src/beta.mjs:20\nAwait shutdown before releasing ownership."),
  ], [], "current-head");
  assert.equal(findings.length, 2);
  const unresolved = extractBodyOnlyFindings([
    review(100, "### src/alpha.mjs:10\nAwait shutdown before releasing ownership."),
    review(101, "### src/beta.mjs:20\nAwait shutdown before releasing ownership."),
  ], [{ ...disposition(100), updatedAt: "2026-10-22T20:02:00Z" }], "current-head");
  assert.deepEqual(unresolved.map(finding => finding.reviewId), [101]);
});

test("summary cards have one disposition identity while explanation changes remain evidence", () => {
  const card = explanation => `<summary><picture><img></picture>Timeout</summary>${explanation}`;
  for (const body of [card("The worker can outlive cancellation."),
    `<details>${card("The worker can outlive cancellation.")}</details>`]) {
    const findings = extractBodyOnlyFindings([review(100, body)], [], "current-head");
    assert.deepEqual(findings[0].unsettledConcerns, ["Timeout"]);
    assert.deepEqual(extractBodyOnlyFindings([review(100, body)], [disposition(100, "Timeout fixed.")], "current-head"), []);
  }
  const findings = extractBodyOnlyFindings([
    review(100, `<details>${card("The worker can outlive cancellation.")}</details>`),
    review(101, `<details>${card("A new retry branch releases ownership before shutdown.")}</details>`),
  ], [], "current-head");
  assert.equal(findings.length, 2);
});

test("nested cards, standalone cards, and following Markdown sections retain independent concerns", () => {
  const card = (title, explanation) => `<summary><picture><img></picture>${title}</summary>${explanation}`;
  const timeout = card("Timeout", "The worker can outlive cancellation.");
  const ownership = card("Ownership", "The retry releases ownership before shutdown.");
  for (const body of [
    `<details>${timeout}<details>${ownership}</details>More timeout evidence.</details>`,
    `${timeout}\n${ownership}`,
    `${timeout}\n### Ownership\nThe retry releases ownership before shutdown.`,
  ]) {
    const findings = extractBodyOnlyFindings([review(100, body)], [disposition(100, "Timeout fixed.")], "current-head");
    assert.equal(findings.length, 1);
    assert.equal(findings[0].unsettledConcerns.length, 1);
    assert.match(findings[0].unsettledConcerns[0], /Ownership|retry releases ownership/);
  }
});

test("new evidence attached to an existing inline link still requires disposition", () => {
  const body = title => `### Findings\n- [${title}](https://github.com/example/repo/pull/1#discussion_r42)`;
  const findings = extractBodyOnlyFindings([
    review(100, body("Check retained evidence")),
    review(101, body("The new migration path deletes retained evidence")),
  ], [{ ...disposition(100), updatedAt: "2026-10-22T20:02:00Z" }], "current-head");
  assert.deepEqual(findings.map(finding => finding.reviewId), [101]);
});

test("headings inside balanced cards remain evidence, unlike following standalone sections", () => {
  const card = `<summary><picture><img></picture>Timeout</summary>\n### Reproduction\nThe worker outlives cancellation.`;
  const balanced = `<details>${card}</details>`;
  const findings = extractBodyOnlyFindings([review(100, balanced)], [], "current-head");
  assert.deepEqual(findings[0].unsettledConcerns, ["Timeout"]);
  assert.deepEqual(extractBodyOnlyFindings([review(100, balanced)], [disposition(100, "Timeout fixed.")], "current-head"), []);
  const standalone = extractBodyOnlyFindings([review(100, card)], [disposition(100, "Timeout fixed.")], "current-head");
  assert.equal(standalone.length, 1);
  assert.match(standalone[0].unsettledConcerns[0], /worker outlives/);
});

test("each card retains its own location when reviews swap cards under the same headings", () => {
  const card = title => `<details><summary><picture><img></picture>${title}</summary>Check cancellation.</details>`;
  const body = (first, second) => `### src/alpha.mjs:10\n${card(first)}\n### src/beta.mjs:20\n${card(second)}`;
  const findings = extractBodyOnlyFindings([
    review(100, body("Timeout", "Validation")),
    review(101, body("Validation", "Timeout")),
  ], [], "current-head");
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map(finding => finding.relatedReviewIds), [[100], [101]]);
  const details = findings.flatMap(finding => finding.unsettledConcernDetails);
  assert.equal(new Set(details.map(concern => concern.id)).size, 4);
  const duplicateTitles = review(100, body("Timeout", "Timeout"));
  const duplicateFindings = extractBodyOnlyFindings([duplicateTitles], [disposition(100, "Timeout fixed.")], "current-head");
  assert.equal(duplicateFindings[0].unsettledConcerns.length, 2);
  const firstId = duplicateFindings[0].unsettledConcernDetails[0].id;
  const partial = extractBodyOnlyFindings([duplicateTitles], [disposition(100, `${firstId} fixed.`)], "current-head");
  assert.equal(partial[0].unsettledConcerns.length, 1);
  assert.match(partial[0].unsettledConcernDetails[0].context, /beta/);
});

test("prose has a concise explicit identity without copying evidence or clearing other concerns", () => {
  const prose = "The cancellation worker releases ownership before the child process has fully stopped, allowing another worker to adopt the same running process.";
  const card = `<details><summary><picture><img></picture>Timeout</summary>Wait for shutdown.</details>`;
  const first = review(100, `${summary(prose)}\n${card}`);
  const findings = extractBodyOnlyFindings([first], [], "current-head");
  const detail = findings[0].unsettledConcernDetails.find(concern => concern.evidence.includes(prose));
  assert.match(detail.id, /^concern:[a-f0-9]{16}$/);
  const partial = extractBodyOnlyFindings([first], [disposition(100, `${detail.id} fixed.`)], "current-head");
  assert.deepEqual(partial[0].unsettledConcerns, ["Timeout"]);
  assert.deepEqual(extractBodyOnlyFindings([first], [disposition(100, `${detail.id} and Timeout fixed.`)], "current-head"), []);
  const renewed = extractBodyOnlyFindings([first, review(101, `${summary(prose)}\n${card}`)],
    [disposition(100, `${detail.id} and Timeout fixed.`)], "current-head");
  assert.deepEqual(renewed.map(finding => finding.reviewId), [101]);
  const changed = extractBodyOnlyFindings([review(100, `${summary(`${prose} A new retry also loses ownership.`)}\n${card}`)],
    [disposition(100, `${detail.id} and Timeout fixed.`)], "current-head");
  assert.equal(changed[0].unsettledConcernDetails.length, 1);
  assert.notEqual(changed[0].unsettledConcernDetails[0].id, detail.id);
});

test("same headline, different authors, or an early comment cannot settle distinct findings", () => {
  const findings = extractBodyOnlyFindings([
    review(100, summary("Check retained evidence before adopting journals.")),
    review(101, summary("Check retained evidence before adopting journals."), { author: { login: "alice" } }),
    review(102, summary("The timeout can leave an owned process running.")),
  ], [disposition(102)], "current-head");
  assert.deepEqual(findings.map(finding => finding.reviewId), [100, 101, 102]);
});

test("deduplication never clears an active changes-requested decision", () => {
  const findings = extractBodyOnlyFindings([
    review(100, summary("Check retained evidence before adopting journals.")),
    review(101, summary("Check retained evidence before adopting journals."), { state: "CHANGES_REQUESTED" }),
  ], [disposition(100)], "current-head");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].state, "CHANGES_REQUESTED");
  assert.equal(findings[0].reviewId, 101);
  const emptyDecision = extractBodyOnlyFindings([
    review(100, "", { state: "CHANGES_REQUESTED" }),
  ], [disposition(100)], "current-head");
  assert.equal(emptyDecision.length, 1);
});

test("resolved inline links do not hide nested or same-line body-only evidence", () => {
  const link = "- [Fixed timeout](https://github.com/example/repo/pull/1#discussion_r42)";
  for (const body of [
    `${summary("")}\n${link}\n<details><summary>Previously missed</summary>The cancellation path still releases ownership too early.</details>`,
    `${summary("")}\n${link} The cancellation path still releases ownership too early.`,
  ]) {
    const findings = extractBodyOnlyFindings([review(100, body)], [], "current-head", new Set([42]));
    assert.equal(findings.length, 1);
    assert.match(findings[0].unsettledConcerns[0], /cancellation path/);
  }
});

test("status summaries cannot hide unlinked evidence or prove an inline concern resolved", () => {
  for (const status of ["1 open issue", "1 resolved since last review"]) {
    const wrap = text => `### Findings\n<details><summary><strong>${status}</strong></summary>\n${text}\n</details>`;
    const concrete = extractBodyOnlyFindings([
      review(100, wrap("The cancellation path releases ownership before shutdown completes.")),
    ], [], "current-head");
    assert.equal(concrete.length, 1);
    assert.match(concrete[0].unsettledConcerns[0], /cancellation path/);
    const linked = review(100, wrap("- [Check cancellation](https://github.com/example/repo/pull/1#discussion_r42)"));
    assert.equal(extractBodyOnlyFindings([linked], [], "current-head").length, 1);
    assert.deepEqual(extractBodyOnlyFindings([linked], [], "current-head", new Set([42])), []);
  }
});

test("Copilot What changed in this PR summary and New/Existing tags do not fabricate body findings after inline threads resolve", () => {
  const ccrBody = [
    "<!-- ccr-overview-v2 -->",
    "### 🟡 Changes recommended",
    "<details open>",
    "<summary><strong>2 open issues</strong></summary>",
    "- <picture><img alt=\"High\" /></picture> [Fix preview read](https://github.com/example/repo/pull/1#discussion_r42) · New",
    "- <picture><img alt=\"High\" /></picture> [Fix test paths](https://github.com/example/repo/pull/1#discussion_r43) · Existing",
    "</details>",
    "<details>",
    "<summary><strong>What changed in this PR</strong></summary>",
    "Summary of changed files.",
    "| File | Description |",
    "| --- | --- |",
    "| a.ts | Updated logic |",
    "</details>",
    "<sub>Review effort: Balanced</sub>",
  ].join("\n");
  assert.deepEqual(extractBodyOnlyFindings([review(100, ccrBody)], [], "current-head", new Set([42, 43])), []);
  // Still detects real unlinked prose alongside the summary block
  const withProse = ccrBody.replace("### 🟡 Changes recommended", "### 🟡 Changes recommended\n\nUnlinked race condition in worker teardown.");
  const proseFindings = extractBodyOnlyFindings([review(100, withProse)], [], "current-head", new Set([42, 43]));
  assert.equal(proseFindings.length, 1);
  assert.match(proseFindings[0].unsettledConcerns[0], /Unlinked race condition/);

  // Human reviews with the same <details> summary heading are NOT stripped
  const humanSummary = "<details><summary><strong>What changed in this PR</strong></summary>\nPlease check the retry loop edge case.\n</details>";
  const humanFindings = extractBodyOnlyFindings(
    [review(101, humanSummary, { author: { login: "alice" } })],
    [],
    "current-head",
  );
  assert.equal(humanFindings.length, 1);
  assert.match(humanFindings[0].unsettledConcerns[0], /retry loop edge case/);

  // Multiline <picture> match must NOT span across bullets and erase independent evidence from an earlier bullet
  const multiBullet = [
    "- <picture><img alt=\"High\" /></picture> [Fix preview read](https://github.com/example/repo/pull/1#discussion_r42) Still drops cleared scope marker.",
    "- <picture><img alt=\"High\" /></picture> [Fix test paths](https://github.com/example/repo/pull/1#discussion_r43) · New",
  ].join("\n");
  const multiBulletFindings = extractBodyOnlyFindings([review(102, multiBullet)], [], "current-head", new Set([42, 43]));
  assert.equal(multiBulletFindings.length, 1);
  assert.match(multiBulletFindings[0].unsettledConcerns[0], /Still drops cleared scope marker/);

  // Nested actionable <details> card inside a Copilot "What changed in this PR" block must NOT be stripped
  const nestedDetailsBody = [
    "<details>",
    "<summary><strong>What changed in this PR</strong></summary>",
    "<details><summary>Unresolved nested concern</summary>",
    "Nested body-only evidence that must remain blocking.",
    "</details>",
    "</details>",
  ].join("\n");
  const nestedDetailsFindings = extractBodyOnlyFindings([review(103, nestedDetailsBody)], [], "current-head");
  assert.equal(nestedDetailsFindings.length, 1);
  assert.match(nestedDetailsFindings[0].unsettledConcerns.join("\n"), /Unresolved nested concern/);
});

test("the production poll honors edited consolidated dispositions without waiving later feedback", async () => {
  const args = parsePrWatchArgs(["once", "--repo", "example/repo", "--pr", "1", "--head", "current-head", "--since-comment-id", "500"]);
  const body = summary("Check retained evidence before adopting journals.");
  for (const [updatedAt, ready] of [
    [undefined, false],
    ["2026-10-22T20:01:30Z", true],
  ]) {
    const result = await evaluatePrPollTick(args, request => {
      if (request.kind !== "graphql") {
        return { ok: true, status: 200, headers: {}, data: { workflow_runs: [] } };
      }
      assert.match(request.query, /createdAt\s+updatedAt/);
      return {
        ok: true,
        status: 200,
        headers: {},
        data: { data: { repository: { pullRequest: {
          state: "OPEN",
          headRefOid: "current-head",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: null,
          reviewRequests: { nodes: [] },
          reviews: { nodes: [review(100, body), review(101, body)] },
          reviewThreads: { nodes: [] },
          comments: { nodes: [{ ...disposition(100, updatedAt ? "Revalidated review 101." : ""), databaseId: 500, updatedAt }] },
          commits: { nodes: [{ commit: { statusCheckRollup: {
            state: "SUCCESS",
            contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] },
          } } }] },
        } } } },
      };
    });

    test("the production poll exposes concise identities and keeps partially addressed prose blocking", async () => {
      const args = parsePrWatchArgs(["once", "--repo", "example/repo", "--pr", "1", "--head", "current-head", "--since-comment-id", "500"]);
      const body = "### src/alpha.mjs:10\nThe cancellation path releases ownership before shutdown.\n" +
        "<details><summary><picture><img></picture>Timeout</summary>\n### Reproduction\nThe worker outlives cancellation.</details>";
      let response = "";
      const poll = () => evaluatePrPollTick(args, request => ({
        ok: true, status: 200, headers: {},
        data: request.kind !== "graphql" ? { workflow_runs: [] } : { data: { repository: { pullRequest: {
          state: "OPEN", headRefOid: "current-head", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
          reviewRequests: { nodes: [] }, reviews: { nodes: [review(101, body)] }, reviewThreads: { nodes: [] },
          comments: { nodes: response ? [{ databaseId: 500, body: response, createdAt: "2026-10-22T20:02:00Z" }] : [] },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: {
            nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
          } } } }] },
        } } } },
      }));
      const first = await poll();
      const details = first.events[0].bodyFindings[0].unsettledConcernDetails;
      assert.equal(details.length, 2);
      const prose = details.find(concern => concern.evidence.includes("releases ownership"));
      response = `Review 101: ${prose.id} fixed.`;
      const partial = await poll();
      assert.equal(partial.events[0].type, "FEEDBACK_ACTION_NEEDED");
      assert.deepEqual(partial.events[0].bodyFindings[0].unsettledConcerns, ["Timeout"]);
      response += " Timeout fixed.";
      assert.equal((await poll()).events[0].type, "PR_READY_TO_MERGE");
    });
    assert.equal(result.events.some(event => event.type === "PR_READY_TO_MERGE"), ready, JSON.stringify(result.events));
    assert.equal(result.events.some(event => event.type === "FEEDBACK_ACTION_NEEDED"), !ready, JSON.stringify(result.events));
  }
});

test("declined and resolved Copilot threads plus settled prose dispositions clear FEEDBACK_ACTION_NEEDED without code commits", async () => {
  const proseWarning = "parseHeader might receive null when optional headers are omitted.";
  const body = `<!-- ccr-overview-v2 -->\n\n### 🔵 Needs a closer look\n\n${proseWarning}\n\n**No open issues**\n\n<details>\n<summary><strong>1 open issue</strong></summary>\n\n* [Add async mutex state machine](https://github.com/example-org/sample-repo/pull/7#discussion_r88)\n</details>`;
  let threadResolved = false;
  let conversationComments = [];

  assert.equal(
    extractBodyOnlyFindings(
      [review(103, "* [Unlinked bracketed warning; see [resolved item](https://github.com/example-org/sample-repo/pull/7#discussion_r88)")],
      [],
      "current-head",
      new Set([88]),
    ).length,
    1,
    "bracketed prose preceding a resolved inline link must remain unsettled",
  );

  const runPoll = (sinceCommentId) =>
    evaluatePrPollTick(
      parsePrWatchArgs(["once", "--repo", "example-org/sample-repo", "--pr", "7", "--head", "current-head", "--since-comment-id", String(sinceCommentId)]),
      request => ({
        ok: true,
        status: 200,
        headers: {},
        data: request.kind !== "graphql" ? { workflow_runs: [] } : {
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "current-head",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: { nodes: [review(104, body)] },
                reviewThreads: {
                  nodes: [
                    {
                      id: "PRRT_declined_bot",
                      isResolved: threadResolved,
                      isOutdated: false,
                      path: "src/parser.mjs",
                      line: 14,
                      comments: {
                        nodes: [{ databaseId: 88, author: { login: "copilot-pull-request-reviewer" }, body: "Add an async mutex and retry state machine." }],
                      },
                    },
                  ],
                },
                comments: { nodes: conversationComments },
                commits: {
                  nodes: [{
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] },
                      },
                    },
                  }],
                },
              },
            },
          },
        },
      }),
    );

  // Before triage (cursor 608): both the inline Copilot thread and the prose warning require action.
  conversationComments = [{ databaseId: 608, createdAt: "2026-10-22T20:00:00Z", body: "Initial context." }];
  const initial = await runPoll(608);
  assert.equal(initial.events[0].type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(initial.events[0].latestCommentId, 608);
  assert.equal(initial.events[0].unresolvedThreads.length, 1);
  const proseDetail = initial.events[0].bodyFindings[0].unsettledConcernDetails.find(c => c.evidence.includes("parseHeader"));
  assert.ok(proseDetail);

  // During triage, a human reviewer posts comment 609 before the disposition comment 610 is created.
  threadResolved = true;
  conversationComments = [
    ...conversationComments,
    { databaseId: 609, createdAt: "2026-10-22T20:05:30Z", author: { login: "alice" }, body: "Should malformed headers also log a metric?" },
    {
      databaseId: 610,
      createdAt: "2026-10-22T20:06:00Z",
      body: `Review 104 (${proseDetail.id}): Declined - src/parser.mjs:9 already rejects null inputs with a TypeError covered by test/parser.test.mjs; no speculative guard needed.`,
    },
  ];

  // Retaining the previous cursor (608) delivers intervening human comment 609 via NEW_PR_COMMENTS instead of skipping it.
  const intervening = await runPoll(608);
  assert.equal(intervening.events[0].type, "NEW_PR_COMMENTS");
  assert.deepEqual(intervening.events[0].comments.map(c => c.databaseId), [609, 610]);
  assert.equal(intervening.events[0].latestCommentId, 610);

  // After handling 609/610, polling at latestCommentId (610) yields PR_READY_TO_MERGE without looping FEEDBACK_ACTION_NEEDED.
  const settled = await runPoll(610);
  assert.equal(settled.events.length, 1);
  assert.equal(settled.events[0].type, "PR_READY_TO_MERGE");
});

test("computeReviewLoopGuards tracks human approvals, dismissals, automated review-fix rounds, and pause recommendation", () => {
  const botThread = {
    threadId: "PRRT_bot_1",
    comments: [{ commentId: 1, author: "copilot-pull-request-reviewer", body: "Consider renaming." }],
  };
  const humanThread = {
    threadId: "PRRT_human_1",
    comments: [{ commentId: 2, author: "alice", body: "Please clarify this invariant." }],
  };
  const botBodyFinding = {
    reviewId: 201,
    author: "copilot-pull-request-reviewer",
    state: "COMMENTED",
    unsettledConcerns: ["Minor style nit"],
  };
  const blockingBotFinding = {
    reviewId: 202,
    author: "copilot-pull-request-reviewer",
    state: "CHANGES_REQUESTED",
    unsettledConcerns: ["Blocking defect"],
  };

  // Active human approval + dismissed human approval + non-blocking bot thread => pause recommended
  const approvedGuards = computeReviewLoopGuards({
    headOid: "head-2",
    reviews: [
      review(100, "", { author: { __typename: "User", login: "alice" }, state: "DISMISSED", commit: { oid: "head-1" } }),
      review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-2" } }),
      review(102, "Looks good overall", { author: { __typename: "User", login: "alice" }, state: "COMMENTED", commit: { oid: "head-2" } }),
      review(105, "", { author: { __typename: "Bot", login: "copilot-pull-request-reviewer" }, state: "APPROVED", commit: { oid: "head-2" } }),
    ],
    unresolvedThreads: [botThread],
    bodyFindings: [],
  });
  assert.equal(approvedGuards.humanApproved, true);
  assert.deepEqual(approvedGuards.activeHumanApprovals, ["alice"]);
  assert.equal(approvedGuards.dismissedHumanApprovals, 1);
  assert.equal(approvedGuards.automatedReviewFixRounds, 0);
  assert.equal(approvedGuards.reviewSnowballCapReached, false);
  assert.equal(approvedGuards.pauseBotFixLoopRecommended, true);

  // Human reply on a bot-created thread keeps pauseBotFixLoopRecommended false
  const withHumanReplyOnBotThread = computeReviewLoopGuards({
    headOid: "head-2",
    reviews: [
      review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-2" } }),
    ],
    unresolvedThreads: [
      {
        threadId: "t-bot-human-reply",
        comments: [
          { author: "copilot-pull-request-reviewer", authorTypename: "Bot", body: "Nit" },
          { author: "alice", authorTypename: "User", body: "Please address this before merging" },
        ],
      },
    ],
    bodyFindings: [],
  });
  assert.equal(withHumanReplyOnBotThread.humanApproved, true);
  assert.equal(withHumanReplyOnBotThread.pauseBotFixLoopRecommended, false);

  // Active human CHANGES_REQUESTED overrides prior approval for that reviewer and blocks pausing even when reviewDecision is null
  const withHumanChangesRequested = computeReviewLoopGuards({
    headOid: "head-2",
    reviews: [
      review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-2" } }),
      review(103, "", { author: { __typename: "User", login: "bob" }, state: "APPROVED", commit: { oid: "head-1" } }),
      review(104, "Wait, fix this", { author: { __typename: "User", login: "bob" }, state: "CHANGES_REQUESTED", commit: { oid: "head-2" } }),
    ],
    unresolvedThreads: [botThread],
    bodyFindings: [],
  });
  assert.equal(withHumanChangesRequested.humanApproved, true);
  assert.deepEqual(withHumanChangesRequested.activeHumanApprovals, ["alice"]);
  assert.equal(withHumanChangesRequested.pauseBotFixLoopRecommended, false);

  // Human thread or blocking CHANGES_REQUESTED prevents pausing bot fix loop
  const withHumanThread = computeReviewLoopGuards({
    headOid: "head-2",
    reviews: [review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-2" } })],
    unresolvedThreads: [botThread, humanThread],
    bodyFindings: [],
  });
  assert.equal(withHumanThread.humanApproved, true);
  assert.equal(withHumanThread.pauseBotFixLoopRecommended, false);

  const withBlockingBot = computeReviewLoopGuards({
    headOid: "head-2",
    reviews: [review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-2" } })],
    unresolvedThreads: [],
    bodyFindings: [blockingBotFinding],
  });
  assert.equal(withBlockingBot.pauseBotFixLoopRecommended, false);

  // Snowball cap counts distinct prior commit OIDs reviewed by bots (excluding errored Copilot reviews and current head)
  const capGuards = computeReviewLoopGuards({
    headOid: "head-3",
    reviews: [
      review(100, "Round 1 bot comment", { commit: { oid: "head-1" } }),
      review(101, "Second bot on same commit head-1", { author: { __typename: "Bot", login: "coderabbitai" }, commit: { oid: "head-1" } }),
      review(102, "Copilot encountered an error and was unable to review this pull request.", { commit: { oid: "head-err" } }),
      review(103, "Round 2 bot comment", { commit: { oid: "head-2" } }),
      review(104, "Current head bot comment", { commit: { oid: "head-3" } }),
    ],
    unresolvedThreads: [],
    bodyFindings: [botBodyFinding],
  });
  assert.equal(capGuards.humanApproved, false);
  assert.equal(capGuards.automatedReviewFixRounds, 2);
  assert.equal(capGuards.reviewSnowballCapReached, true);
  assert.equal(capGuards.pauseBotFixLoopRecommended, true);

  // No feedback => pauseBotFixLoopRecommended stays false even when guards are active
  const cleanGuards = computeReviewLoopGuards({
    headOid: "head-3",
    reviews: [
      review(100, "Round 1", { commit: { oid: "head-1" } }),
      review(101, "Round 2", { commit: { oid: "head-2" } }),
      review(102, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-3" } }),
    ],
    unresolvedThreads: [],
    bodyFindings: [],
  });
  assert.equal(cleanGuards.humanApproved, true);
  assert.equal(cleanGuards.reviewSnowballCapReached, true);
  assert.equal(cleanGuards.pauseBotFixLoopRecommended, false);
});

test("FEEDBACK_ACTION_NEEDED surfaces review-loop guard fields and tailors remediation for human approvals and snowball cap", async () => {
  const runTick = ({ reviews, threads }) =>
    evaluatePrPollTick(
      parsePrWatchArgs(["once", "--repo", "example-org/sample-repo", "--pr", "19", "--head", "head-3", "--since-comment-id", "10"]),
      (request) => ({
        ok: true,
        status: 200,
        headers: {},
        data: request.kind !== "graphql" ? { workflow_runs: [] } : {
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head-3",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: { nodes: reviews },
                reviewThreads: { nodes: threads },
                comments: { nodes: [{ databaseId: 10, createdAt: "2026-10-22T20:00:00Z", body: "init" }] },
                commits: {
                  nodes: [{
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] },
                      },
                    },
                  }],
                },
              },
            },
          },
        },
      }),
    );

  const botThread = {
    id: "PRRT_bot_nit",
    isResolved: false,
    isOutdated: false,
    path: "src/app.mjs",
    line: 12,
    comments: {
      nodes: [{ databaseId: 77, author: { __typename: "Bot", login: "coderabbitai" }, body: "Consider extracting a helper." }],
    },
  };

  // Case 1: Human approval active + dismissed approval + non-blocking bot thread
  const approvedTick = await runTick({
    reviews: [
      review(100, "", { author: { __typename: "User", login: "alice" }, state: "DISMISSED", commit: { oid: "head-1" } }),
      review(101, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-3" } }),
      review(102, "", { author: { __typename: "Bot", login: "copilot-pull-request-reviewer" }, state: "COMMENTED", commit: { oid: "head-3" } }),
    ],
    threads: [botThread],
  });
  const approvedEvent = approvedTick.events[0];
  assert.equal(approvedEvent.type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(approvedEvent.humanApproved, true);
  assert.deepEqual(approvedEvent.activeHumanApprovals, ["alice"]);
  assert.equal(approvedEvent.dismissedHumanApprovals, 1);
  assert.equal(approvedEvent.automatedReviewFixRounds, 0);
  assert.equal(approvedEvent.reviewSnowballCapReached, false);
  assert.equal(approvedEvent.pauseBotFixLoopRecommended, true);
  assert.equal(approvedTick.status.humanApproved, true);
  assert.equal(approvedTick.status.pauseBotFixLoopRecommended, true);
  assert.match(approvedEvent.remediation, /Human approval is active \(alice\)/);
  assert.match(approvedEvent.remediation, /stop pushing non-blocking bot fixes/i);
  assert.match(approvedEvent.remediation, /Disposition non-blocking automated feedback without pushing/i);
  assert.match(approvedEvent.remediation, /ask_user/);

  // Case 2: Snowball cap reached (>= 2 rounds) without human approval
  const capTick = await runTick({
    reviews: [
      review(100, "", { commit: { oid: "head-1" } }),
      review(101, "", { commit: { oid: "head-2" } }),
      review(102, "", { commit: { oid: "head-3" } }),
    ],
    threads: [botThread],
  });
  const capEvent = capTick.events[0];
  assert.equal(capEvent.type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(capEvent.humanApproved, false);
  assert.equal(capEvent.automatedReviewFixRounds, 2);
  assert.equal(capEvent.reviewSnowballCapReached, true);
  assert.equal(capEvent.pauseBotFixLoopRecommended, true);
  assert.equal(capTick.status.automatedReviewFixRounds, 2);
  assert.equal(capTick.status.reviewSnowballCapReached, true);
  assert.match(capEvent.remediation, /Automated review-fix cap reached \(2 rounds\)/);
  assert.match(capEvent.remediation, /gut-check/);
  assert.match(capEvent.remediation, /ask_user/);

  // Case 3: Neither human approval nor snowball cap => default remediation
  const normalTick = await runTick({
    reviews: [
      review(100, "", { commit: { oid: "head-2" } }),
      review(101, "", { commit: { oid: "head-3" } }),
    ],
    threads: [botThread],
  });
  const normalEvent = normalTick.events[0];
  assert.equal(normalEvent.type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(normalEvent.humanApproved, false);
  assert.equal(normalEvent.automatedReviewFixRounds, 1);
  assert.equal(normalEvent.reviewSnowballCapReached, false);
  assert.equal(normalEvent.pauseBotFixLoopRecommended, false);
  assert.match(normalEvent.remediation, /^Address or disposition the reported feedback/);

  // Case 4: Clean approved PR emits PR_READY_TO_MERGE with status containing human-approval guards
  const readyTick = await runTick({
    reviewDecision: "APPROVED",
    reviews: [
      review(100, "", { author: { __typename: "User", login: "alice" }, state: "APPROVED", commit: { oid: "head-3" } }),
      review(101, "", { commit: { oid: "head-3" } }),
    ],
    threads: [],
  });
  assert.equal(readyTick.events[0]?.type, "PR_READY_TO_MERGE");
  assert.equal(readyTick.status?.humanApproved, true);
  assert.deepEqual(readyTick.status?.activeHumanApprovals, ["alice"]);
});
