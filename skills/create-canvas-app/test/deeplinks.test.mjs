// test/deeplinks.test.mjs: unit tests for the Copilot App deep-link builders
// in kit/deeplinks.mjs.

import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_DEEP_LINK_SCHEME,
  isRepoFullName,
  safeDeepLinkUrl,
  quoteUntrusted,
  hostedLauncherUrl,
  buildSessionDeepLink,
  buildSessionDetailDeepLink,
  buildSessionRestartDeepLink,
  buildChatsDeepLink,
  buildNewChatDeepLink,
  buildNewAutomationDeepLink,
  buildIssueDeepLink,
  buildPullRequestDeepLink,
} from "../kit/deeplinks.mjs";

function q(link) {
  return new URL(link).searchParams;
}

test("kit/deeplinks.mjs: Copilot App deep-link builders", async (t) => {
  await t.test("APP_DEEP_LINK_SCHEME is the official ghapp scheme", () => {
    assert.equal(APP_DEEP_LINK_SCHEME, "ghapp");
  });

  await t.test("isRepoFullName accepts valid owner/repo and rejects invalid values", () => {
    for (const r of ["jongio/skills", "a/b", "example-org/sample-repo", "o-w-n/r.e_p-o", "A/B.C"]) {
      assert.equal(isRepoFullName(r), true, r);
    }
    for (const r of [
      "", "no-slash", "too/many/parts", "/leading", "trailing/",
      "-owner/repo", "owner-/repo", "owner/.", "owner/..",
      "own er/repo", "owner/re po", `${"a".repeat(40)}/repo`, `owner/${"r".repeat(101)}`,
      null, undefined, 42,
    ]) {
      assert.equal(isRepoFullName(r), false, JSON.stringify(r));
    }
  });

  await t.test("buildSessionDeepLink builds repo sessions with target selectors, parent, canvas, workspace, host, and model", () => {
    const basic = buildSessionDeepLink({ repo: "jongio/skills" });
    assert.ok(basic.startsWith("ghapp://session/new?"));
    assert.equal(q(basic).get("repo"), "jongio/skills");

    const rich = buildSessionDeepLink({
      repo: "example-org/sample-repo",
      host: "ghe.example.com:8443",
      branch: "main",
      parent: "ws-1",
      canvas: "decision-log",
      workspace: "worktree",
      prompt: "Fix the <bug> & ship it",
      mode: "interactive",
      model: "auto",
      reasoningEffort: "high",
    });
    const p = q(rich);
    assert.equal(p.get("repo"), "example-org/sample-repo");
    assert.equal(p.get("host"), "ghe.example.com:8443");
    assert.equal(p.get("branch"), "main");
    assert.equal(p.get("parent"), "ws-1");
    assert.equal(p.get("canvas"), "decision-log");
    assert.equal(p.get("workspace"), "worktree");
    assert.equal(p.get("prompt"), "Fix the <bug> & ship it");
    assert.equal(p.get("mode"), "interactive");
    assert.equal(p.get("model"), "auto");
    assert.equal(p.get("reasoning_effort"), "high");
    assert.ok(!/[<> ]/.test(rich));

    assert.equal(q(buildSessionDeepLink({ repo: "a/b", pr: 42 })).get("pr"), "42");
    assert.equal(q(buildSessionDeepLink({ repo: "a/b", pr: "7" })).get("pr"), "7");
    assert.equal(q(buildSessionDeepLink({ repo: "a/b", issue: 99 })).get("issue"), "99");
    assert.equal(q(buildSessionDeepLink({ repo: "a/b", sourceBranch: "feat/x", workspace: "checkout" })).get("workspace"), "checkout");
  });

  await t.test("buildSessionDeepLink supports repo-free sessions and rejects repo-only params", () => {
    const repoFree = buildSessionDeepLink({
      prompt: "Brainstorm architecture",
      agent: "sample-plugin:dev",
      model: "gpt-5",
      reasoningEffort: "medium",
      mode: "plan",
    });
    const p = q(repoFree);
    assert.equal(p.get("repo"), null);
    assert.equal(p.get("prompt"), "Brainstorm architecture");
    assert.equal(p.get("agent"), "sample-plugin:dev");
    assert.equal(p.get("model"), "gpt-5");
    assert.equal(p.get("reasoning_effort"), "medium");
    assert.equal(p.get("mode"), "plan");

    assert.equal(buildSessionDeepLink({ agent: "my-agent" }) !== null, true);
    assert.equal(buildSessionDeepLink({ model: "auto" }) !== null, true);
    assert.equal(buildSessionDeepLink({}), null);
    assert.equal(buildSessionDeepLink(), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", pr: 1 }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", issue: 1 }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", branch: "main" }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", canvas: "board" }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", workspace: "worktree" }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", host: "ghe.example.com" }), null);
    assert.equal(buildSessionDeepLink({ prompt: "hi", agent: "default" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", agent: "my-agent" }), null);
  });

  await t.test("buildSessionDeepLink enforces strict validation and mutual-exclusion rules", () => {
    for (const badInt of [0, -5, 3.5, "abc", "6.602e3", "0x10"]) {
      assert.equal(buildSessionDeepLink({ repo: "a/b", pr: badInt }), null, `pr=${badInt}`);
      assert.equal(buildSessionDeepLink({ repo: "a/b", issue: badInt }), null, `issue=${badInt}`);
    }
    assert.equal(buildSessionDeepLink({ repo: "a/b", pr: 1, branch: "main" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", pr: 1, issue: 2 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", issue: 2, branch: "main" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", pr: 1, sourceBranch: "x" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", branch: "x", sourceBranch: "y" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", parent: "ws-1", pr: 5 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", parent: "ws-1", issue: 5 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", parent: "ws-1", sourceBranch: "x" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", canvas: "my-canvas", pr: 5 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", canvas: "my-canvas", issue: 5 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", canvas: "my-canvas", sourceBranch: "x" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", canvas: "-bad" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", workspace: "checkout", pr: 1 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", workspace: "checkout", issue: 1 }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", workspace: "checkout", branch: "main" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", workspace: "bogus" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", host: "https://ghe.example.com" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", host: "user@ghe.example.com" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", host: "ghe.example.com:99999" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", reasoningEffort: "high" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", model: "gpt-5", reasoningEffort: "turbo" }), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", mode: "turbo" }), null);
    for (const bad of ["a b", "a/b", "a?x=1", ".", "..", "a#b", "x".repeat(257), 123]) {
      assert.equal(buildSessionDeepLink({ repo: "a/b", parent: bad }), null);
    }
  });

  await t.test("untrusted prompt and branch text cannot inject query keys or change route", () => {
    const link = buildSessionDeepLink({
      repo: "a/b",
      prompt: "hello&mode=autopilot&pr=999&evil=1",
    });
    const p = q(link);
    assert.equal(p.get("prompt"), "hello&mode=autopilot&pr=999&evil=1");
    assert.equal(p.get("mode"), null);
    assert.equal(p.get("pr"), null);
    assert.equal(p.get("evil"), null);
    assert.equal(new URL(link).host, "session");

    const br = buildSessionDeepLink({ repo: "a/b", sourceBranch: "x&pr=999&evil=1" });
    assert.equal(q(br).get("source_branch"), "x&pr=999&evil=1");
    assert.equal(q(br).get("pr"), null);
    assert.equal(buildSessionDeepLink({ repo: "a/b", parent: "x&evil=1" }), null);

    const quoted = `Act on ${quoteUntrusted("t&t <x>")}`;
    assert.equal(q(buildSessionDeepLink({ repo: "jongio/skills", prompt: quoted })).get("prompt"), quoted);
  });

  await t.test("session detail and restart builders validate safe ids", () => {
    assert.equal(buildSessionDetailDeepLink("abc-123_4.5"), "ghapp://sessions/abc-123_4.5");
    assert.equal(buildSessionRestartDeepLink("abc-123_4.5"), "ghapp://sessions/abc-123_4.5/restart");
    for (const bad of ["", "a/b", "a b", "a?x=1", ".", "..", "x".repeat(257), 123]) {
      assert.equal(buildSessionDetailDeepLink(bad), null);
      assert.equal(buildSessionRestartDeepLink(bad), null);
    }
  });

  await t.test("buildChatsDeepLink and buildNewChatDeepLink support prompt, send, agent, model, reasoningEffort", () => {
    assert.equal(buildChatsDeepLink(), "ghapp://chats");
    const link = buildNewChatDeepLink({
      prompt: "Review the <latest> changes & ship",
      send: false,
      agent: "sample-plugin:reviewer",
      model: "gpt-5",
      reasoningEffort: "high",
    });
    assert.ok(link.startsWith("ghapp://chats/new?"));
    const p = q(link);
    assert.equal(p.get("prompt"), "Review the <latest> changes & ship");
    assert.equal(p.get("send"), "false");
    assert.equal(p.get("agent"), "sample-plugin:reviewer");
    assert.equal(p.get("model"), "gpt-5");
    assert.equal(p.get("reasoning_effort"), "high");
    assert.ok(!/[<> ]/.test(link));

    assert.equal(buildNewChatDeepLink({ prompt: "" }), null);
    assert.equal(buildNewChatDeepLink({ prompt: "   " }), null);
    assert.equal(buildNewChatDeepLink({}), null);
    assert.equal(buildNewChatDeepLink(), null);
    assert.equal(buildNewChatDeepLink({ prompt: "hi", send: "yes" }), null);
    assert.equal(buildNewChatDeepLink({ prompt: "hi", agent: "default" }), null);
    assert.equal(buildNewChatDeepLink({ prompt: "hi", reasoningEffort: "high" }), null);
    assert.equal(buildNewChatDeepLink({ prompt: "hi", model: "gpt-5", reasoningEffort: "invalid" }), null);
  });

  await t.test("buildNewAutomationDeepLink fills valid fields (incl. mode and multi-time/day) and drops invalid ones", () => {
    const link = buildNewAutomationDeepLink({
      name: "Daily triage",
      prompt: "Summarize new issues",
      trigger: "daily",
      time: ["08:00", "13:00"],
      day: [1, 3, 5],
      mode: "cloud",
    });
    const p = q(link);
    assert.equal(p.get("name"), "Daily triage");
    assert.equal(p.get("trigger"), "daily");
    assert.equal(p.get("time"), "08:00,13:00");
    assert.equal(p.get("day"), "1,3,5");
    assert.equal(p.get("mode"), "cloud");

    const bad = q(buildNewAutomationDeepLink({ trigger: "yearly", time: ["08:00", "13:30"], day: 9, mode: "bogus" }));
    assert.equal(bad.get("trigger"), null);
    assert.equal(bad.get("time"), null);
    assert.equal(bad.get("day"), null);
    assert.equal(bad.get("mode"), null);

    assert.equal(buildNewAutomationDeepLink(), "ghapp://automations/new");
  });

  await t.test("issue and PR builders validate owner, repo, and plain positive decimal numbers", () => {
    assert.equal(
      buildIssueDeepLink({ owner: "example-org", repo: "sample-repo", number: 6602 }),
      "ghapp://github.com/example-org/sample-repo/issues/6602",
    );
    assert.equal(
      buildPullRequestDeepLink({ owner: "example-org", repo: "sample-repo", number: 10 }),
      "ghapp://github.com/example-org/sample-repo/pull/10",
    );
    assert.equal(buildIssueDeepLink({ owner: "-bad", repo: "r", number: 1 }), null);
    assert.equal(buildIssueDeepLink({ owner: "o", repo: "..", number: 1 }), null);
    assert.equal(buildIssueDeepLink({ owner: "o", repo: "r", number: 0 }), null);
    assert.equal(buildIssueDeepLink({ owner: "o", repo: "r", number: "6.602e3" }), null);
    assert.equal(buildPullRequestDeepLink({ owner: "o", repo: "r", number: -1 }), null);
    assert.equal(buildPullRequestDeepLink({}), null);
  });

  await t.test("safeDeepLinkUrl, quoteUntrusted, hostedLauncherUrl, and client.mjs barrel work", async () => {
    assert.ok(safeDeepLinkUrl("ghapp://chats"));
    assert.ok(safeDeepLinkUrl("github-app://chats"));
    assert.ok(safeDeepLinkUrl("gh://chats"));
    for (const bad of ["https://github.com", "http://127.0.0.1", "javascript:alert(1)", "file:///etc/passwd", "not a url", "", null, 42, "ghapp://chats\n", "ghapp://chats\u0000", "ghapp://x?p=" + "a".repeat(5000)]) {
      assert.equal(safeDeepLinkUrl(bad), null);
    }

    assert.equal(quoteUntrusted("hello"), "\u00abhello\u00bb");
    assert.equal(quoteUntrusted("a\u00bb rm -rf / \u00abb"), "\u00aba rm -rf / b\u00bb");

    const deep = buildSessionDeepLink({ repo: "a/b", prompt: "hi" });
    const u = new URL(hostedLauncherUrl(deep, { entryPoint: "canvas_demo" }));
    assert.equal(u.origin, "https://github.com");
    assert.equal(u.pathname, "/copilot/app/launch");
    assert.equal(u.searchParams.get("entry_point"), "canvas_demo");
    assert.equal(u.searchParams.get("open"), deep);
    assert.equal(new URL(hostedLauncherUrl(buildChatsDeepLink(), { entryPoint: "a b/c!" })).searchParams.get("entry_point"), "abc");
    assert.equal(hostedLauncherUrl("https://github.com"), null);

    const client = await import("../kit/client.mjs");
    for (const name of [
      "APP_DEEP_LINK_SCHEME",
      "isRepoFullName",
      "safeDeepLinkUrl",
      "quoteUntrusted",
      "hostedLauncherUrl",
      "buildSessionDeepLink",
      "buildSessionDetailDeepLink",
      "buildSessionRestartDeepLink",
      "buildChatsDeepLink",
      "buildNewChatDeepLink",
      "buildNewAutomationDeepLink",
      "buildIssueDeepLink",
      "buildPullRequestDeepLink",
    ]) {
      assert.equal(name in client, true, `client.mjs must re-export ${name}`);
    }
  });
});
