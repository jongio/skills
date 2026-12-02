#!/usr/bin/env node
// Summarizes a paired comparison.eval.yaml JSONL export (general-purpose vs dev).
// Usage: node evals/dev/scripts/compare-report.mjs <results.jsonl> [--json]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ARMS = ["default", "dev"];

function extractSubagentInfo(trial) {
  const events = trial.trajectory?.events ?? [];
  const childEvents = events.filter((e) => e.agentId != null);
  const models = [
    ...new Set(
      childEvents
        .filter((e) => e.type === "token_usage" && typeof e.data?.model === "string" && e.data.model.trim())
        .map((e) => e.data.model.trim()),
    ),
  ].sort();
  const skills = [
    ...new Set(
      childEvents
        .filter((e) => e.type === "skill_activation" && typeof e.data?.name === "string")
        .map((e) => e.data.name),
    ),
  ].sort();
  const details = trial.gradeResult?.details ?? [];
  const failedGraders = details
    .filter((d) => d && d.passed === false)
    .map((d) => d.configuredName || d.name || d.graderType);
  const parentFailed = failedGraders.some((name) => /^tool-calls-arm-/.test(name));
  const tokens = trial.trajectory?.metrics?.tokenUsage?.totalTokens ?? null;
  const durationMs = Number.isFinite(trial.durationMs) ? trial.durationMs : null;
  const errored = trial.status !== "success" || trial.gradeResult?.status === "error";
  return {
    passed: !errored && trial.gradeResult?.passed === true,
    errored,
    parentFailed,
    score: Number.isFinite(trial.gradeResult?.score) ? trial.gradeResult.score : null,
    models,
    skills,
    failedGraders,
    tokens,
    durationMs,
    status: trial.status,
  };
}

export function summarizeComparison(records) {
  const summary = records.find((r) => r.type === "run-summary");
  const trials = records.filter((r) => r.type === "trial-result");
  if (!summary || trials.length === 0) {
    throw new Error("Expected a Vally JSONL export with trial-result and run-summary records.");
  }

  const byTask = new Map();
  for (const trial of trials) {
    const match = /^(.*)-(default|dev)$/.exec(trial.stimulus ?? "");
    if (!match) continue;
    const [, task, arm] = match;
    if (!byTask.has(task)) byTask.set(task, { default: [], dev: [] });
    byTask.get(task)[arm].push(extractSubagentInfo(trial));
  }
  if (byTask.size === 0) {
    throw new Error("Expected at least one paired comparison trial (-default / -dev) in the JSONL export.");
  }

  const tasks = [];
  let devWins = 0;
  let defaultWins = 0;
  let ties = 0;
  let modelMismatches = 0;

  for (const [task, arms] of byTask.entries()) {
    const summarizeArm = (runs) => {
      const passedCount = runs.filter((r) => r.passed).length;
      const errorCount = runs.filter((r) => r.errored).length;
      const parentFailures = runs.filter((r) => r.parentFailed).length;
      const allSingleModel = runs.length > 0 && runs.every((r) => r.models.length === 1);
      const models = [...new Set(runs.flatMap((r) => r.models))].sort();
      const skills = [...new Set(runs.flatMap((r) => r.skills))].sort();
      const failedGraders = [...new Set(runs.flatMap((r) => r.failedGraders))].sort();
      const tokenValues = runs.map((r) => r.tokens).filter((v) => Number.isFinite(v));
      const durValues = runs.map((r) => r.durationMs).filter((v) => Number.isFinite(v));
      return {
        runs: runs.length,
        passed: passedCount,
        errors: errorCount,
        parentFailures,
        allSingleModel,
        rate: runs.length ? passedCount / runs.length : 0,
        models,
        skills,
        failedGraders,
        meanTokens: tokenValues.length ? Math.round(tokenValues.reduce((a, b) => a + b, 0) / tokenValues.length) : null,
        meanMs: durValues.length ? Math.round(durValues.reduce((a, b) => a + b, 0) / durValues.length) : null,
      };
    };

    const def = summarizeArm(arms.default);
    const dev = summarizeArm(arms.dev);
    const sameModel =
      def.allSingleModel &&
      dev.allSingleModel &&
      def.models.length === 1 &&
      dev.models.length === 1 &&
      def.models[0] === dev.models[0];
    if (!sameModel) modelMismatches++;

    const parentIssue = def.parentFailures > 0 || dev.parentFailures > 0;
    const errorIssue = def.errors > 0 || dev.errors > 0;
    const unbalanced = def.runs === 0 || dev.runs === 0 || def.runs !== dev.runs;
    let outcome = "tie";
    if (parentIssue) {
      outcome = "ambiguous (parent tool violation)";
    } else if (errorIssue) {
      outcome = "ambiguous (execution/grading error)";
    } else if (unbalanced) {
      outcome = "ambiguous (unbalanced arms)";
    } else if (!sameModel) {
      outcome = "ambiguous (model mismatch)";
    } else if (dev.rate > def.rate) {
      outcome = "dev";
      devWins++;
    } else if (def.rate > dev.rate) {
      outcome = "default";
      defaultWins++;
    } else {
      ties++;
    }

    tasks.push({ task, default: def, dev, sameModel, parentIssue, errorIssue, unbalanced, outcome });
  }

  const totalRuns = (arm) => tasks.reduce((n, t) => n + t[arm].runs, 0);
  const totalPassed = (arm) => tasks.reduce((n, t) => n + t[arm].passed, 0);
  const parentIssues = tasks.filter((t) => t.parentIssue).length;
  const incomplete =
    Boolean(summary.hadExecutionErrors || summary.hadGradingErrors) ||
    parentIssues > 0 ||
    tasks.some((t) => t.default.runs === 0 || t.dev.runs === 0 || t.default.runs !== t.dev.runs);

  return {
    runId: summary.runId ?? null,
    incomplete,
    parentIssues,
    modelMismatches,
    totals: {
      default: { passed: totalPassed("default"), runs: totalRuns("default") },
      dev: { passed: totalPassed("dev"), runs: totalRuns("dev") },
    },
    outcomes: { devWins, defaultWins, ties },
    tasks,
  };
}

export function renderComparisonReport(report) {
  const lines = [
    "| Task | general-purpose | dev | Skills (default / dev) | Models matched | Outcome |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const t of report.tasks) {
    const defSkills = t.default.skills.join(", ") || "none";
    const devSkills = t.dev.skills.join(", ") || "none";
    lines.push(
      `| ${t.task} | ${t.default.passed}/${t.default.runs} | ${t.dev.passed}/${t.dev.runs} | ${defSkills} / ${devSkills} | ${t.sameModel ? "yes" : "no"} | ${t.outcome} |`,
    );
  }
  lines.push(
    "",
    `Totals: general-purpose ${report.totals.default.passed}/${report.totals.default.runs} vs dev ${report.totals.dev.passed}/${report.totals.dev.runs} (dev wins: ${report.outcomes.devWins}, default wins: ${report.outcomes.defaultWins}, ties: ${report.outcomes.ties}).`,
  );
  if (report.modelMismatches > 0) {
    lines.push(`Warning: ${report.modelMismatches} task(s) did not confirm identical single child model IDs.`);
  }
  if (report.incomplete) {
    lines.push("Incomplete run: execution/grading errors or unbalanced trial counts detected.");
  }
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node compare-report.mjs <results.jsonl> [--json]");
    process.exit(2);
  }
  const records = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const report = summarizeComparison(records);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderComparisonReport(report));
  }
  if (report.incomplete) process.exitCode = 2;
}
