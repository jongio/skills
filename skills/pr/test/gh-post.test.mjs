import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGitHubClient } from "../scripts/lib/github-client.mjs";
import {
  executeGhPost,
  parseGhPostArgs,
  runCli,
  validateDescriptionStructure,
  validateMarkdownBody,
  validateTitle,
} from "../scripts/gh-post.mjs";

test("rejects the exact PowerShell double-quoted PR comment mangling signature", () => {
  // Exact result of PowerShell double-quoting:
  // "Addressed review 123 in [\`a84792dd\`](https://github.com/example-org/sample-repo/commit/a84792dd) : updated \`myFunction\` wording to \`the eval runner\` and verified \`pnpm check\` passes."
  const mangled =
    "Addressed review 123 in [\\\x0784792dd\\](https://github.com/example-org/sample-repo/commit/a84792dd) : " +
    "updated \\myFunction\\ wording to \\\the eval runner\\ and verified \\pnpm check\\ passes.";
  const result = validateMarkdownBody(mangled);
  assert.equal(result.ok, false);
  const codes = new Set(result.errors.map((e) => e.code));
  assert.ok(codes.has("control_char"), "must flag BEL (\\x07) from `a");
  assert.ok(codes.has("backslash_tab"), "must flag \\\\t from \\`t");
  assert.ok(codes.has("mangled_markdown_link"), "must flag [\\...\\](...) link corruption");
  assert.ok(codes.has("powershell_mangled_code_span"), "must flag stray \\word\\ wrappers");
});

test("rejects every forbidden control character even inside fenced code blocks", () => {
  for (const [code, label] of [
    [0x00, "NUL"],
    [0x07, "BEL"],
    [0x08, "BS"],
    [0x0b, "VT"],
    [0x0c, "FF"],
    [0x0d, "CR"],
    [0x1b, "ESC"],
    [0x7f, "DEL"],
  ]) {
    const ch = String.fromCharCode(code);
    const fenced = `\`\`\`text\nhello${ch}world\n\`\`\``;
    const res = validateMarkdownBody(fenced, { allowEscapedBackticks: true });
    assert.equal(res.ok, false, `must reject ${label} even inside code fences`);
    assert.equal(res.errors[0].code, "control_char");
  }

  // PowerShell double-quoted \`r produces bare \r while normal CRLF line endings remain valid
  const bareCr = validateMarkdownBody("Updated \\\runCli\\ and \\\repo\\ in PR.\r\n");
  assert.equal(bareCr.ok, false);
  assert.ok(bareCr.errors.some((e) => e.code === "control_char"));
  assert.equal(validateMarkdownBody("Line one.\r\nLine two.\r\n").ok, true);
});

test("rejects escaped backticks, unbalanced inline backticks, unclosed fences, and empty bodies", () => {
  assert.equal(validateMarkdownBody("").ok, false);
  assert.equal(validateMarkdownBody("   \n\t ").ok, false);

  const escaped = validateMarkdownBody("Updated \\`myFunction\\` in commit.");
  assert.equal(escaped.ok, false);
  assert.ok(escaped.errors.some((e) => e.code === "escaped_backtick"));

  const allowedEscaped = validateMarkdownBody("Escape syntax: \\`code\\`", {
    allowEscapedBackticks: true,
  });
  assert.equal(allowedEscaped.ok, true);

  const unbalanced = validateMarkdownBody("Updated `myFunction wording without closing tick.");
  assert.equal(unbalanced.ok, false);
  assert.ok(unbalanced.errors.some((e) => e.code === "unbalanced_backticks"));

  const unclosedFence = validateMarkdownBody("Summary:\n\n```js\nconst x = 1;\n");
  assert.equal(unclosedFence.ok, false);
  assert.ok(unclosedFence.errors.some((e) => e.code === "unclosed_code_fence"));

  const mangledHexLink = validateMarkdownBody(
    "Fixed in [\\d84792dd\\](https://github.com/example-org/sample-repo/commit/d84792dd).",
  );
  assert.equal(mangledHexLink.ok, false);
  assert.ok(mangledHexLink.errors.some((e) => e.code === "mangled_markdown_link"));

  // PowerShell \`n splits the link across lines inside the same paragraph
  const mangledNewlineLink = validateMarkdownBody(
    "Fixed [\\\node\\](https://example.com) in PR.",
  );
  assert.equal(mangledNewlineLink.ok, false);
  assert.ok(mangledNewlineLink.errors.some((e) => e.code === "mangled_markdown_link"));

  // Quoted or list-indented fence that ends implicitly when container ends must flag unclosed fence AND validate subsequent prose
  const implicitlyEndedQuotedFence = validateMarkdownBody(
    [
      "> ```js",
      "> const x = 1;",
      "",
      "Fixed [\\d84792dd\\](https://example.com) after blockquote.",
    ].join("\n"),
  );
  assert.equal(implicitlyEndedQuotedFence.ok, false);
  const quotedCodes = new Set(implicitlyEndedQuotedFence.errors.map((e) => e.code));
  assert.ok(quotedCodes.has("unclosed_code_fence"), "must flag unclosed blockquote fence");
  assert.ok(quotedCodes.has("mangled_markdown_link"), "must still validate prose after blockquote ends");

  const implicitlyEndedListFence = validateMarkdownBody(
    [
      "- ```js",
      "  const x = 1;",
      "",
      "Fixed [\\d84792dd\\](https://example.com) after list.",
    ].join("\n"),
  );
  assert.equal(implicitlyEndedListFence.ok, false);
  const listCodes = new Set(implicitlyEndedListFence.errors.map((e) => e.code));
  assert.ok(listCodes.has("unclosed_code_fence"), "must flag unclosed list fence");
  assert.ok(listCodes.has("mangled_markdown_link"), "must still validate prose after list ends");
});

test("top-level fenced code blocks do not close prematurely on quoted or deeply indented fences", () => {
  const topLevelWithQuotedAndIndented = validateMarkdownBody(
    [
      "```markdown",
      "Example inside top-level fence:",
      "> ```",
      "    ```",
      "Literal \\` inside top-level fence stays ignored.",
      "```",
    ].join("\n"),
  );
  assert.equal(
    topLevelWithQuotedAndIndented.ok,
    true,
    `unexpected errors: ${JSON.stringify(topLevelWithQuotedAndIndented.errors)}`,
  );

  // CommonMark allows 1-3 leading spaces on top-level fences with unindented content/closer
  const indentedTopLevelFence = validateMarkdownBody(
    [
      "  ```js",
      "const x = 1;",
      "```",
    ].join("\n"),
  );
  assert.equal(
    indentedTopLevelFence.ok,
    true,
    `unexpected errors: ${JSON.stringify(indentedTopLevelFence.errors)}`,
  );

  // List-contained fences allow opener/closer anywhere within [listContentIndent, listContentIndent + 3]
  const listFourSpaceOpenerTwoSpaceCloser = validateMarkdownBody(
    [
      "- Example:",
      "    ```js",
      "  const x = 1;",
      "  ```",
    ].join("\n"),
  );
  assert.equal(
    listFourSpaceOpenerTwoSpaceCloser.ok,
    true,
    `unexpected errors: ${JSON.stringify(listFourSpaceOpenerTwoSpaceCloser.errors)}`,
  );

  const listTwoSpaceOpenerFiveSpaceCloser = validateMarkdownBody(
    [
      "- Example:",
      "  ```js",
      "  const x = 1;",
      "     ```",
    ].join("\n"),
  );
  assert.equal(
    listTwoSpaceOpenerFiveSpaceCloser.ok,
    true,
    `unexpected errors: ${JSON.stringify(listTwoSpaceOpenerFiveSpaceCloser.errors)}`,
  );
});

test("inline code spans cannot cross list-item, heading, or table-cell boundaries to hide mangled links", async () => {
  const crossListItem = [
    "- Check `one",
    "- Fixed [\\d84792dd\\](https://example.com) with `two",
  ].join("\n");
  const crossHeading = [
    "# Heading `one",
    "Fixed [\\d84792dd\\](https://example.com) with `two",
  ].join("\n");
  const crossTableCells = [
    "| Item | Notes |",
    "| --- | --- |",
    "| Check `one | Fixed [\\d84792dd\\](https://example.com) with `two |",
  ].join("\n");
  const crossTableCellsNoOuterPipes = [
    "Item | Notes",
    "--- | ---",
    "Check `one | Fixed [\\d84792dd\\](https://example.com) with `two",
  ].join("\n");

  for (const [label, sample] of [
    ["list items", crossListItem],
    ["heading/paragraph", crossHeading],
    ["table cells", crossTableCells],
    ["table cells without outer pipes", crossTableCellsNoOuterPipes],
  ]) {
    const res = validateMarkdownBody(sample);
    assert.equal(res.ok, false, `${label}: must fail validation`);
    const codes = new Set(res.errors.map((e) => e.code));
    assert.ok(codes.has("unbalanced_backticks"), `${label}: must reject unclosed backticks`);
    assert.ok(codes.has("mangled_markdown_link"), `${label}: must catch mangled link`);

    let calls = 0;
    const postRes = await executeGhPost(
      parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "42", "--body-stdin"]),
      sample,
      async () => {
        calls += 1;
        return { ok: true, status: 201, data: { id: 1 } };
      },
    );
    assert.equal(postRes.ok, false, `${label}: executeGhPost must fail closed`);
    assert.equal(calls, 0, `${label}: zero network calls allowed`);
  }

  // Legitimate multiline inline code, non-table prose with pipes, and valid GFM tables remain valid
  const multilineValid = validateMarkdownBody(
    [
      "- Check `multi",
      "  line` span.",
      "",
      "| `a|b` |",
      "",
      "| File | Change |",
      "| --- | --- |",
      "| `gh-post.mjs` | Fixed [`a84792dd`](https://example.com) with `a\\|b` |",
      "# Use `a|b`",
      "| Col1 | Col2 |",
      "| --- | --- |",
      "| x | y |",
      "- Use `a|b`",
    ].join("\n"),
  );
  assert.equal(multilineValid.ok, true, `unexpected errors: ${JSON.stringify(multilineValid.errors)}`);
});

test("accepts valid GitHub Markdown including commit links, code fences, Windows paths, and hard breaks", () => {
  const valid = [
    "Addressed review 123 in [`a84792dd`](https://github.com/example-org/sample-repo/commit/a84792dd): updated `myFunction` wording to `the eval runner` and verified `pnpm check` passes.",
    "",
    "Paths: C:\\code\\skills\\pr\\SKILL.md, skills\\pr\\scripts\\gh-post.mjs, and \\\\server\\share\\file.txt.",
    "",
    "Escaped backslash before code span: \\\\`code` and link with trailing literal backslash [path\\\\](https://example.com).",
    "",
    "Multi-backtick inline code: ``use `a` or \\` safely``.",
    "",
    "Hard line break example\\",
    "continues on the next line.",
    "",
    "1. Numbered list item with 4-space indented fence containing a blank line:",
    "",
    "    ```js",
    "    const a = 1;",
    "",
    "    const b = 2;",
    "    ```",
    "",
    "- ```js",
    "  const c = 3;",
    "",
    "  const d = 4;",
    "  ```",
    "",
    "> Blockquote with fenced code block:",
    "> ```powershell",
    "> Write-Output \"\\`a\"",
    ">",
    "> Write-Output 'done'",
    "> ```",
    "",
    "```powershell",
    "@'",
    "Literal \\` and \t inside a fenced code block are fine.",
    "'@ | node skills\\pr\\scripts\\gh-post.mjs pr-comment --repo example-org/sample-repo --pr 42 --body-stdin",
    "```",
  ].join("\n");

  const res = validateMarkdownBody(valid);
  assert.equal(res.ok, true, `unexpected validation errors: ${JSON.stringify(res.errors)}`);
  assert.deepEqual(res.errors, []);
});

test("validateTitle rejects multiline, empty, and mangled titles", () => {
  assert.equal(validateTitle("fix(pr): validate outgoing Markdown").ok, true);
  assert.equal(validateTitle("").ok, false);
  assert.equal(validateTitle("line 1\nline 2").ok, false);
  assert.equal(validateTitle("fix \\`gh-post\\`").ok, false);
  assert.equal(validateTitle("fix \x07title").ok, false);
});

test("title checks count code points and block invalid PR updates before posting", async () => {
  const title = "a".repeat(71) + "\u{1F680}";
  assert.ok(validateTitle(title).ok);
  assert.ok(validateTitle("Keep $schema in C:\\app\\.config\\").ok);
  assert.ok(validateTitle("Open path=\\\\server\\share and C:\\").ok);
  assert.throws(() => parseGhPostArgs(["validate", "--title", "", "--body-stdin"]), /Missing value/);
  for (const [value, code] of [
    [title + "b", "title_too_long"],
    ["fix \u2013 export", "unicode_dash"],
    ["fix \u2014 export", "unicode_dash"],
    ["Preserve schema=\\", "mangled_backslash"],
    ["Restore schema \\ in plugin.json", "mangled_backslash"],
    ["Restore schema \\", "mangled_backslash"],
  ]) {
    const args = parseGhPostArgs(["pr-body", "--repo", "example-org/sample-repo", "--pr", "1", "--title", value, "--body-stdin"]);
    const result = await executeGhPost(args, "Export selected rows.", () => assert.fail("unexpected post"));
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === code));
  }
});

test("parseGhPostArgs rejects inline --body/--comment flags, dot-segment repos, and invalid options", () => {
  for (const flag of ["--body", "-b", "--comment", "-c", "--body=hello", "--comment=hi"]) {
    assert.throws(
      () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", flag, "hi"]),
      /forbidden to prevent shell quoting corruption/i,
    );
  }
  for (const badRepo of ["../repo", "owner/..", "./repo", "owner/.", "noslash", "a/b/c"]) {
    assert.throws(
      () => parseGhPostArgs(["pr-comment", "--repo", badRepo, "--pr", "1", "--body-stdin"]),
      /Invalid or missing --repo/,
    );
  }
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "0", "--body-stdin"]),
    /Invalid --pr/,
  );
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin", "--body-file", "x.md"]),
    /not both/,
  );
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1"]),
    /requires --body-file/,
  );
  assert.throws(
    () => parseGhPostArgs(["review-reply", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"]),
    /requires both --pr <number> and --comment-id/i,
  );
  assert.throws(
    () => parseGhPostArgs(["issue-close", "--repo", "example-org/sample-repo", "--issue", "9", "--reason", "other"]),
    /Invalid --reason/,
  );
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin", "--bogus"]),
    /Unknown option/,
  );
  assert.throws(() => parseGhPostArgs(["unknown-cmd"]), /Unknown subcommand/);
  assert.throws(() => parseGhPostArgs(["pr-comment", "--repo"]), /Missing value for --repo/);
  assert.throws(
    () => parseGhPostArgs(["pr-body", "--repo", "example-org/sample-repo", "--body-stdin"]),
    /pr-body requires --pr/,
  );
  assert.throws(
    () => parseGhPostArgs(["issue-comment", "--repo", "example-org/sample-repo", "--body-stdin"]),
    /issue-comment requires --issue/,
  );
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--body-stdin"]),
    /pr-comment requires --pr/,
  );
  assert.throws(
    () =>
      parseGhPostArgs([
        "review-reply",
        "--repo",
        "example-org/sample-repo",
        "--pr",
        "1",
        "--comment-id",
        "2",
        "--resolve-thread",
        "bad id",
        "--body-stdin",
      ]),
    /Invalid --resolve-thread/,
  );
  assert.equal(parseGhPostArgs([]).help, true);
  assert.equal(parseGhPostArgs(["pr-comment", "--help"]).help, true);
  assert.equal(
    parseGhPostArgs(["pr-comment", "--host", "GHE.Example.com", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"]).host,
    "ghe.example.com",
  );
  assert.throws(
    () => parseGhPostArgs(["pr-comment", "--host", "https://github.com", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"]),
    /Invalid --host/,
  );
});

test("executeGhPost covers help, stdin CLI, error status codes, and commentless issue-close", async () => {
  let helpOut = "";
  const helpRes = await runCli(["--help"], { stdout: (s) => { helpOut += s; } });
  assert.equal(helpRes.help, true);
  assert.match(helpOut, /inline --body\/--comment flags are forbidden/i);

  // runCli reading stdin and setting exitCode = 1 on validation failure
  let exitCode = 0;
  let badOut = "";
  const badRes = await runCli(["validate", "--body-stdin"], {
    readStdin: async () => "Broken [\\\x07abc\\](https://example.com)",
    stdout: (s) => { badOut += s; },
    setExitCode: (code) => { exitCode = code; },
  });
  assert.equal(badRes.ok, false);
  assert.equal(exitCode, 1);
  assert.equal(JSON.parse(badOut).ok, false);

  // review-reply without --resolve-thread
  const replyOnlyArgs = parseGhPostArgs([
    "review-reply",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--comment-id",
    "999",
    "--body-stdin",
  ]);
  const replyOnlyRes = await executeGhPost(replyOnlyArgs, "Addressed in `abc1234`.", async () => ({
    ok: true,
    status: 201,
    data: { id: 901, html_url: "https://example.com/r/901" },
  }));
  assert.equal(replyOnlyRes.ok, true);
  assert.equal(replyOnlyRes.resolved, false);

  // issue-close without comment body
  const closeOnlyArgs = parseGhPostArgs([
    "issue-close",
    "--repo",
    "example-org/sample-repo",
    "--issue",
    "19",
    "--reason",
    "not_planned",
  ]);
  const closeOnlyRes = await executeGhPost(closeOnlyArgs, null, async (input) => {
    assert.equal(input.method, "PATCH");
    assert.equal(input.body.state_reason, "not_planned");
    return { ok: true, status: 200, data: { html_url: "https://example.com/issues/19" } };
  });
  assert.equal(closeOnlyRes.ok, true);
  assert.equal(closeOnlyRes.commentPosted, false);
  assert.equal(closeOnlyRes.closed, true);

  // Non-OK HTTP errors across write modes
  const failExec = async () => ({ ok: false, status: 403, error: "Forbidden" });
  for (const argv of [
    ["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"],
    ["review-reply", "--repo", "example-org/sample-repo", "--pr", "1", "--comment-id", "2", "--body-stdin"],
    ["pr-body", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"],
    ["issue-comment", "--repo", "example-org/sample-repo", "--issue", "1", "--body-stdin"],
  ]) {
    const failed = await executeGhPost(parseGhPostArgs(argv), "Valid body.", failExec);
    assert.equal(failed.ok, false);
    assert.equal(failed.posted, false);
    assert.equal(failed.status, 403);
  }

  // 502 server error after dispatch -> outcome is unknown so caller reconciles before retrying
  const ambiguous502 = await executeGhPost(
    parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"]),
    "Valid body.",
    async () => ({ ok: false, status: 502, headers: { "content-type": "text/html" }, error: "Bad Gateway" }),
  );
  assert.equal(ambiguous502.ok, false);
  assert.equal(ambiguous502.outcome, "unknown");

  // UTF-8 BOM stripped cleanly by runCli
  let bomSent = "";
  await runCli(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "1", "--body-stdin"], {
    readStdin: async () => "\uFEFFClean UTF-8 body with café.",
    execFn: async (input) => {
      bomSent = input.body.body;
      return { ok: true, status: 201, data: { id: 10, html_url: "https://example.com/10" } };
    },
    stdout: () => {},
  });
  assert.equal(bomSent, "Clean UTF-8 body with café.");

  // Bad PR title fails closed with zero network calls
  let titleCalls = 0;
  const badTitle = await executeGhPost(
    parseGhPostArgs(["pr-body", "--repo", "example-org/sample-repo", "--pr", "1", "--title", "bad \x07title", "--body-stdin"]),
    "Valid body.",
    async () => {
      titleCalls += 1;
      return { ok: true, status: 200, data: {} };
    },
  );
  assert.equal(badTitle.ok, false);
  assert.equal(titleCalls, 0);
});

test("executeGhPost fails closed with zero network calls when Markdown is mangled", async () => {
  let calls = 0;
  const args = parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "42", "--body-stdin"]);
  const res = await executeGhPost(
    args,
    "Fixed in [\\\x0784792dd\\](https://github.com/example-org/sample-repo/commit/a84792dd)",
    async () => {
      calls += 1;
      return { ok: true, status: 201, data: { id: 1 } };
    },
  );
  assert.equal(res.ok, false);
  assert.equal(res.validated, false);
  assert.equal(res.posted, false);
  assert.equal(res.outcome, "no_effect");
  assert.equal(calls, 0);
});

test("executeGhPost supports dry-run and validate without network calls", async () => {
  let calls = 0;
  const spy = async () => {
    calls += 1;
    return { ok: true, status: 200, data: {} };
  };
  const valArgs = parseGhPostArgs(["validate", "--body-stdin"]);
  const valRes = await executeGhPost(valArgs, "Clean [`a84792dd`](https://example.com) comment.", spy);
  assert.equal(valRes.ok, true);
  assert.equal(valRes.posted, false);
  assert.equal(calls, 0);

  const dryArgs = parseGhPostArgs([
    "pr-comment",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--body-stdin",
    "--dry-run",
  ]);
  const dryRes = await executeGhPost(dryArgs, "Clean comment.", spy);
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.posted, false);
  assert.equal(calls, 0);
});

test("executeGhPost dispatches exact REST and GraphQL payloads for all write subcommands", async () => {
  const sent = [];
  const mockExec = async (input) => {
    sent.push(input);
    if (input.kind === "graphql") {
      return {
        ok: true,
        status: 200,
        data: { data: { resolveReviewThread: { thread: { id: input.variables.threadId, isResolved: true } } } },
      };
    }
    return {
      ok: true,
      status: 201,
      data: { id: 555, html_url: "https://github.com/example-org/sample-repo/pull/42#issuecomment-555" },
    };
  };

  // Create PR comment
  const createArgs = parseGhPostArgs(["pr-comment", "--repo", "example-org/sample-repo", "--pr", "42", "--body-stdin"]);
  const createRes = await executeGhPost(createArgs, "Fixed in `abc1234`.", mockExec);
  assert.equal(createRes.ok, true);
  assert.equal(createRes.posted, true);
  assert.equal(createRes.updated, false);
  assert.deepEqual(sent.at(-1), {
    method: "POST",
    endpoint: "repos/example-org/sample-repo/issues/42/comments",
    body: { body: "Fixed in `abc1234`." },
  });

  // Update PR comment
  const editArgs = parseGhPostArgs([
    "pr-comment",
    "--repo",
    "example-org/sample-repo",
    "--comment-id",
    "555",
    "--body-stdin",
  ]);
  const editRes = await executeGhPost(editArgs, "Updated body.", mockExec);
  assert.equal(editRes.ok, true);
  assert.equal(editRes.updated, true);
  assert.deepEqual(sent.at(-1), {
    method: "PATCH",
    endpoint: "repos/example-org/sample-repo/issues/comments/555",
    body: { body: "Updated body." },
  });

  // Inline review reply + resolve thread
  const replyArgs = parseGhPostArgs([
    "review-reply",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--comment-id",
    "999",
    "--resolve-thread",
    "PRRT_kwDOExample",
    "--body-stdin",
  ]);
  const replyRes = await executeGhPost(replyArgs, "Fixed in [`abc1234`](https://example.com).", mockExec);
  assert.equal(replyRes.ok, true);
  assert.equal(replyRes.posted, true);
  assert.equal(replyRes.resolved, true);
  assert.equal(sent.at(-2).endpoint, "repos/example-org/sample-repo/pulls/42/comments/999/replies");
  assert.equal(sent.at(-1).kind, "graphql");
  assert.equal(sent.at(-1).variables.threadId, "PRRT_kwDOExample");

  // Update PR body + title
  const bodyArgs = parseGhPostArgs([
    "pr-body",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--title",
    "fix(pr): guard Markdown posting",
    "--body-stdin",
  ]);
  const bodyRes = await executeGhPost(bodyArgs, "## Summary\n\nUpdated `gh-post.mjs`.", mockExec);
  assert.equal(bodyRes.ok, true);
  assert.deepEqual(sent.at(-1), {
    method: "PATCH",
    endpoint: "repos/example-org/sample-repo/pulls/42",
    body: { body: "## Summary\n\nUpdated `gh-post.mjs`.", title: "fix(pr): guard Markdown posting" },
  });

  // Issue comment
  const issueCommentArgs = parseGhPostArgs([
    "issue-comment",
    "--repo",
    "example-org/sample-repo",
    "--issue",
    "17",
    "--body-stdin",
  ]);
  const issueCommentRes = await executeGhPost(issueCommentArgs, "Remaining work tracked.", mockExec);
  assert.equal(issueCommentRes.ok, true);
  assert.equal(sent.at(-1).endpoint, "repos/example-org/sample-repo/issues/17/comments");

  // Issue close with comment
  const closeArgs = parseGhPostArgs([
    "issue-close",
    "--repo",
    "example-org/sample-repo",
    "--issue",
    "17",
    "--reason",
    "completed",
    "--body-stdin",
  ]);
  const closeRes = await executeGhPost(closeArgs, "Resolved in PR #42.", mockExec);
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.commentPosted, true);
  assert.equal(closeRes.closed, true);
  assert.equal(sent.at(-2).endpoint, "repos/example-org/sample-repo/issues/17/comments");
  assert.deepEqual(sent.at(-1), {
    method: "PATCH",
    endpoint: "repos/example-org/sample-repo/issues/17",
    body: { state: "closed", state_reason: "completed" },
  });
});

test("executeGhPost preserves partial and unknown effect outcomes on mid-flight failures", async () => {
  // review-reply succeeds, resolveReviewThread fails -> reports posted: true, resolved: false
  const replyArgs = parseGhPostArgs([
    "review-reply",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--comment-id",
    "999",
    "--resolve-thread",
    "PRRT_fail",
    "--body-stdin",
  ]);
  const partialReply = await executeGhPost(replyArgs, "Declined with rationale.", async (input) => {
    if (input.kind === "graphql") {
      return { ok: true, status: 200, data: { errors: [{ message: "Forbidden" }] } };
    }
    return { ok: true, status: 201, data: { id: 700, html_url: "https://example.com/r/700" } };
  });
  assert.equal(partialReply.ok, false);
  assert.equal(partialReply.posted, true);
  assert.equal(partialReply.resolved, false);
  assert.equal(partialReply.outcome, "partial");
  assert.equal(partialReply.id, 700);

  // issue-close: comment fails -> does NOT close the issue
  let closeCalled = false;
  const closeArgs = parseGhPostArgs([
    "issue-close",
    "--repo",
    "example-org/sample-repo",
    "--issue",
    "17",
    "--body-stdin",
  ]);
  const failedComment = await executeGhPost(closeArgs, "Closed in #42.", async (input) => {
    if (input.method === "PATCH") closeCalled = true;
    return { ok: false, status: 500, error: "Server error" };
  });
  assert.equal(failedComment.ok, false);
  assert.equal(failedComment.commentPosted, false);
  assert.equal(failedComment.closed, false);
  assert.equal(closeCalled, false);

  // issue-close: comment succeeds, close throws -> reports commentPosted: true, outcome: unknown
  const unknownClose = await executeGhPost(closeArgs, "Closed in #42.", async (input) => {
    if (input.method === "POST") {
      return { ok: true, status: 201, data: { id: 801, html_url: "https://example.com/c/801" } };
    }
    throw new Error("socket hang up");
  });
  assert.equal(unknownClose.ok, false);
  assert.equal(unknownClose.commentPosted, true);
  assert.equal(unknownClose.commentId, 801);
  assert.equal(unknownClose.closed, false);
  assert.equal(unknownClose.outcome, "unknown");
});

test("real bundled github-client transport preserves Markdown backticks and links over HTTP JSON", async (t) => {
  const received = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({ method: req.method, url: req.url, body: JSON.parse(raw) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: 4242, html_url: "https://github.com/example-org/sample-repo/pull/42#issuecomment-4242" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const client = createGitHubClient({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    env: { GH_TOKEN: "fixture-token", NO_PROXY: "*" },
  });
  t.after(async () => {
    server.closeAllConnections();
    await client.close();
    await new Promise((r) => server.close(r));
  });

  const tmpDir = mkdtempSync(join(tmpdir(), "gh-post-test-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const bodyFile = join(tmpDir, "comment.md");
  const expectedBody =
    "Addressed review 123 in [`a84792dd`](https://github.com/example-org/sample-repo/commit/a84792dd): updated `myFunction` wording to `the eval runner` and verified `pnpm check` passes.";
  writeFileSync(bodyFile, expectedBody, "utf8");

  let exitCode = 0;
  let stdout = "";
  const result = await runCli(
    ["pr-comment", "--repo", "example-org/sample-repo", "--pr", "42", "--body-file", bodyFile],
    {
      execFn: (input) => client.request(input),
      stdout: (line) => {
        stdout += line;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
    },
  );
  assert.equal(exitCode, 0);
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(stdout).id, 4242);
  assert.equal(received.length, 1);
  assert.equal(received[0].method, "POST");
  assert.equal(received[0].url, "/repos/example-org/sample-repo/issues/42/comments");
  assert.equal(received[0].body.body, expectedBody);
});

test("validateDescriptionStructure validates default PR and issue structures and catches missing or malformed sections", async () => {
  const validPr = [
    "## Summary",
    "Standardizes PR and issue descriptions for reviewers.",
    "",
    "## Why & User Impact",
    "Reviewers previously saw inconsistent headings and walls of text. Now every PR leads with a clear Before -> After user scenario.",
    "",
    "## Changes",
    "- **PR workflow:** Document template precedence and canonical headings.",
    "",
    "## Verification",
    "- `gh-post.test.mjs` passed.",
    "",
    "## Related Issues",
    "- Fixes #459",
  ].join("\n");
  assert.equal(validateDescriptionStructure(validPr, "pr").ok, true);

  const validBug = [
    "## Summary",
    "Daemon exits early when only action_required checks exist.",
    "",
    "## Steps to Reproduce",
    "1. Open a cross-fork PR with action_required workflows.",
    "",
    "## Expected vs. Actual",
    "- **Expected:** Keep polling Copilot review.",
    "- **Actual:** Exited immediately with CI_FAILED.",
    "",
    "## Context / Evidence",
    "",
    "## Acceptance Criteria",
    "- [ ] Polling continues until Copilot review finishes.",
  ].join("\n");
  assert.equal(validateDescriptionStructure(validBug, "issue").ok, true);

  const validFeatureForm = [
    "### Problem",
    "Issues lack a consistent structure.",
    "",
    "### Goal",
    "Ship repository issue forms and default templates.",
    "",
    "### Proposed Scope",
    "- Add `.github/ISSUE_TEMPLATE/` YAML forms.",
    "",
    "### Acceptance Criteria",
    "- [ ] Issue forms exist under `.github/ISSUE_TEMPLATE/`.",
  ].join("\n");
  assert.equal(validateDescriptionStructure(validFeatureForm, "issue").ok, true);

  // Rejects missing required PR sections, empty/comment-only sections, H1 headings, out-of-order headings, and unfilled placeholders
  const brokenPr = [
    "# Duplicate title",
    "",
    "## Verification",
    "<!-- comment only -->",
    "- ",
    "",
    "## Summary",
    "Fixes <number> in <file>.",
  ].join("\n");
  const prRes = validateDescriptionStructure(brokenPr, "pr");
  assert.equal(prRes.ok, false);
  const prCodes = new Set(prRes.errors.map((e) => e.code));
  assert.ok(prCodes.has("h1_heading"), "must reject H1 headings");
  assert.ok(prCodes.has("missing_section"), "must reject missing ## Changes");
  assert.ok(prCodes.has("empty_section"), "must reject comment/bullet-only sections");
  assert.ok(prCodes.has("heading_order"), "must reject out-of-order PR headings");
  assert.ok(prCodes.has("unfilled_placeholder"), "must reject unfilled placeholders");

  // Rejects headingless issue prompt dumps
  const headinglessIssue = validateDescriptionStructure(
    "Fix the thing in file A:\n\n1. Update X\n2. Run tests",
    "issue",
  );
  assert.equal(headinglessIssue.ok, false);
  assert.ok(headinglessIssue.errors.some((e) => e.code === "missing_headings"));

  // Rejects invalid --verify-sections values
  assert.throws(
    () => parseGhPostArgs(["validate", "--verify-sections", "comment", "--body-stdin"]),
    /Invalid --verify-sections/,
  );

  // Opt-in flag verifies required sections in executeGhPost while leaving custom-template PRs unblocked when omitted
  const customRepoPr = "## Motivation\nCustom repo template.\n\n## Test Plan\n- Verified locally.";
  const withoutFlag = await executeGhPost(parseGhPostArgs(["validate", "--body-stdin"]), customRepoPr);
  assert.equal(withoutFlag.ok, true);

  const withFlag = await executeGhPost(
    parseGhPostArgs(["validate", "--verify-sections", "pr", "--body-stdin"]),
    customRepoPr,
  );
  assert.equal(withFlag.ok, false);
  assert.ok(withFlag.errors.some((e) => e.code === "missing_section"));

  // Multiline HTML comments, inline `<!--` code spans, list-contained fences, nested ### subsections, and HTML <area> tags do not cause false positives
  const nuancedPr = [
    "<!--",
    "# Ignored H1 in comment",
    "Fixes <number>",
    "-->",
    "## Summary",
    "Fixes HTML <area> coordinate handling and ignores `<!--` inside inline code.",
    "",
    "## Why & User Impact",
    "Prevents false-positive structure rejections when PR prose mentions HTML tags or comment markers.",
    "",
    "## Changes",
    "### Parser",
    "- ```js",
    "  const ok = true;",
    "  ```",
    "",
    "## Verification",
    "- Unit tests passed.",
    "",
    "## Related Issues",
    "- None",
  ].join("\n");
  assert.equal(validateDescriptionStructure(nuancedPr, "pr").ok, true);

  // Placeholder-only inline code spans like `<command>` are rejected
  const codePlaceholderPr = [
    "## Summary",
    "Adds validator.",
    "",
    "## Why & User Impact",
    "Catches unfilled template placeholders before PR creation.",
    "",
    "## Changes",
    "- Updated parser.",
    "",
    "## Verification",
    "- `<command>` - passed",
    "",
    "## Related Issues",
    "- None",
  ].join("\n");
  assert.ok(
    validateDescriptionStructure(codePlaceholderPr, "pr").errors.some((e) => e.code === "unfilled_placeholder"),
  );

  // Bug without Expected vs. Actual or with empty checkbox fails
  const incompleteBug = [
    "## Summary",
    "Crash on startup.",
    "",
    "## Steps to Reproduce",
    "1. Launch app.",
    "",
    "## Acceptance Criteria",
    "- [ ]",
  ].join("\n");
  const bugRes = validateDescriptionStructure(incompleteBug, "issue");
  assert.equal(bugRes.ok, false);
  assert.ok(bugRes.errors.some((e) => e.code === "empty_section"));
  assert.ok(bugRes.errors.some((e) => e.code === "missing_section"));
});

test("real bundled github-client socket drop reports outcome unknown without erasing prior posted comment", async (t) => {
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: 919, html_url: "https://github.com/example-org/sample-repo/issues/17#issuecomment-919" }));
      });
      return;
    }
    req.socket.destroy();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const client = createGitHubClient({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    env: { GH_TOKEN: "fixture-token", NO_PROXY: "*" },
  });
  t.after(async () => {
    server.closeAllConnections();
    await client.close();
    await new Promise((r) => server.close(r));
  });

  const args = parseGhPostArgs([
    "issue-close",
    "--repo",
    "example-org/sample-repo",
    "--issue",
    "17",
    "--body-stdin",
  ]);
  const res = await executeGhPost(args, "Resolved in PR #42.", (input) => client.request(input));
  assert.equal(res.ok, false);
  assert.equal(res.commentPosted, true);
  assert.equal(res.commentId, 919);
  assert.equal(res.closed, false);
  assert.equal(res.outcome, "unknown");
});
