#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitHubClient, githubHost } from "./lib/github-client.mjs";

const REPO_PART_RE = /^[A-Za-z0-9_.-]+$/;
const HOST_RE = /^[A-Za-z0-9.-]+$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const VALID_MODES = new Set([
  "validate",
  "pr-comment",
  "review-reply",
  "pr-body",
  "issue-comment",
  "issue-close",
]);
const VALID_CLOSE_REASONS = new Set(["completed", "not_planned"]);
const VALID_STRUCTURE_KINDS = new Set(["pr", "issue"]);
const FORBIDDEN_INLINE_FLAGS = new Set(["--body", "-b", "--comment", "-c"]);

const CONTROL_CHAR_NAMES = {
  0x00: "NUL (often caused by PowerShell `0)",
  0x07: "BEL (often caused by PowerShell `a)",
  0x08: "BS (often caused by PowerShell `b)",
  0x0b: "VT (often caused by PowerShell `v)",
  0x0c: "FF (often caused by PowerShell `f)",
  0x0d: "CR (often caused by PowerShell `r)",
  0x1b: "ESC (often caused by PowerShell `e)",
  0x7f: "DEL",
};

const STRAY_BACKSLASH_WRAPPER_RE =
  /(?:^|[\s([{"'])\\([A-Za-z0-9_@./~-][^\\`\n]{0,120}?)\\(?=$|[\s.,;:!?)\]}"'])/;

function findMangledMarkdownLink(text) {
  let pos = 0;
  while (pos < text.length) {
    const closeIdx = text.indexOf("\\](", pos);
    if (closeIdx === -1) return -1;
    let slashes = 0;
    while (closeIdx - slashes >= 0 && text[closeIdx - slashes] === "\\") {
      slashes += 1;
    }
    if (slashes % 2 === 1) {
      const openIdx = text.lastIndexOf("[", closeIdx);
      if (openIdx !== -1 && text.indexOf("]", openIdx) > closeIdx) {
        return openIdx;
      }
    }
    pos = closeIdx + 3;
  }
  return -1;
}

function isEscapedAt(text, index) {
  let slashes = 0;
  let i = index - 1;
  while (i >= 0 && text[i] === "\\") {
    slashes += 1;
    i -= 1;
  }
  return slashes % 2 === 1;
}

function splitGfmTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const hasLeadingPipe = trimmed.startsWith("|");
  const hasTrailingPipe = trimmed.length > 1 && trimmed.endsWith("|") && !isEscapedAt(trimmed, trimmed.length - 1);
  let i = hasLeadingPipe ? 1 : 0;
  const end = hasTrailingPipe ? trimmed.length - 1 : trimmed.length;
  let sawPipe = hasLeadingPipe || hasTrailingPipe;
  const cells = [];
  let current = "";
  while (i < end) {
    if (trimmed[i] === "\\" && i + 1 < end) {
      current += trimmed[i] + trimmed[i + 1];
      i += 2;
      continue;
    }
    if (trimmed[i] === "|") {
      sawPipe = true;
      cells.push(current);
      current = "";
      i += 1;
      continue;
    }
    current += trimmed[i];
    i += 1;
  }
  if (!sawPipe) return null;
  cells.push(current);
  return cells;
}

function isGfmDelimiterRow(line, expectedCols) {
  const cells = splitGfmTableRow(line);
  if (!cells || cells.length !== expectedCols) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function parseFenceContainer(line) {
  let i = 0;
  let quoteDepth = 0;
  while (i < line.length) {
    let spaces = 0;
    while (i + spaces < line.length && line[i + spaces] === " " && spaces < 3) {
      spaces += 1;
    }
    if (line[i + spaces] === ">") {
      quoteDepth += 1;
      i += spaces + 1;
      if (line[i] === " ") i += 1;
      continue;
    }
    break;
  }
  let indent = 0;
  while (i < line.length && line[i] === " ") {
    indent += 1;
    i += 1;
  }
  return { quoteDepth, indent, rest: line.slice(i) };
}

export function detectRemoteFromGit(cwd = process.cwd()) {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      windowsHide: true,
    }).trim();
    const match = remote.match(
      /^(?:https?:\/\/|ssh:\/\/git@|git@)([A-Za-z0-9.-]+)(?::\d+)?[:/]([^/]+\/[^/]+?)(?:\.git)?$/i,
    );
    return match ? { host: match[1].toLowerCase(), repo: match[2] } : { host: "", repo: "" };
  } catch {
    return { host: "", repo: "" };
  }
}

export function detectRepoFromGit(cwd = process.cwd()) {
  return detectRemoteFromGit(cwd).repo;
}

function validateHost(host) {
  const normalized = String(host ?? "").trim().toLowerCase();
  if (!normalized || !HOST_RE.test(normalized) || normalized.startsWith(".") || normalized.endsWith(".")) {
    throw new Error(`Invalid --host "${host}". Expected a hostname such as "github.com".`);
  }
  return normalized;
}

function validateRepoSlug(repo) {
  const parts = typeof repo === "string" ? repo.split("/") : [];
  if (
    parts.length !== 2 ||
    !parts[0] ||
    !parts[1] ||
    parts[0] === "." ||
    parts[0] === ".." ||
    parts[1] === "." ||
    parts[1] === ".." ||
    !REPO_PART_RE.test(parts[0]) ||
    !REPO_PART_RE.test(parts[1])
  ) {
    throw new Error(`Invalid or missing --repo "${repo}". Expected "<owner>/<repo>".`);
  }
  return repo;
}

function parsePositiveInt(raw, flagName) {
  const trimmed = String(raw ?? "").trim();
  if (!POSITIVE_INT_RE.test(trimmed)) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive integer.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a safe positive integer.`);
  }
  return value;
}

function sanitizeSnippet(line, index, radius = 24) {
  const start = Math.max(0, index - radius);
  const end = Math.min(line.length, index + radius);
  return line
    .slice(start, end)
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (ch) => {
      const hex = ch.charCodeAt(0).toString(16).padStart(2, "0");
      return `\\x${hex}`;
    })
    .replace(/\t/g, "\\t");
}

function checkForbiddenControlChars(text, errors) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (let j = 0; j < line.length; j += 1) {
      const code = line.charCodeAt(j);
      const isForbidden =
        (code >= 0x00 && code <= 0x08) ||
        (code >= 0x0b && code <= 0x1f) ||
        code === 0x7f;
      if (isForbidden) {
        const hex = code.toString(16).toUpperCase().padStart(4, "0");
        const label = CONTROL_CHAR_NAMES[code] || `U+${hex}`;
        errors.push({
          code: "control_char",
          line: i + 1,
          message: `Forbidden control character U+${hex} (${label}) detected.`,
          snippet: sanitizeSnippet(line, j),
        });
        break;
      }
    }
  }
}

function scanParagraphInlineCode(lines, startLineNum, options, errors) {
  const proseSegments = [];
  let inCodeTicks = 0;
  let openCodeLine = 0;
  let openCodeSnippet = "";

  for (let offset = 0; offset < lines.length; offset += 1) {
    const line = lines[offset];
    const lineNum = startLineNum + offset;
    let prose = "";
    let i = 0;

    while (i < line.length) {
      if (inCodeTicks === 0) {
        if (line[i] === "\\" && line[i + 1] === "\\") {
          prose += "\\\\";
          i += 2;
          continue;
        }
        if (line[i] === "\\" && line[i + 1] === "`") {
          if (!options.allowEscapedBackticks) {
            errors.push({
              code: "escaped_backtick",
              line: lineNum,
              message: "Literal backslash-escaped backtick (\\`) detected outside a fenced code block.",
              snippet: sanitizeSnippet(line, i),
            });
          }
          prose += "\\`";
          i += 2;
          continue;
        }
        if (line[i] === "`") {
          let run = 1;
          while (line[i + run] === "`") run += 1;
          inCodeTicks = run;
          openCodeLine = lineNum;
          openCodeSnippet = sanitizeSnippet(line, i);
          prose += " ";
          i += run;
          continue;
        }
        prose += line[i];
        i += 1;
      } else if (line[i] === "`") {
        let run = 1;
        while (line[i + run] === "`") run += 1;
        if (run === inCodeTicks) {
          inCodeTicks = 0;
        }
        i += run;
      } else {
        i += 1;
      }
    }
    proseSegments.push({ lineNum, text: prose });
  }

  if (inCodeTicks > 0) {
    errors.push({
      code: "unbalanced_backticks",
      line: openCodeLine,
      message: `Unclosed inline code span (${"`".repeat(inCodeTicks)}) in paragraph.`,
      snippet: openCodeSnippet,
    });
  }

  return proseSegments;
}

export function validateMarkdownBody(text, options = {}) {
  const errors = [];
  if (typeof text !== "string" || text.trim().length === 0) {
    return {
      ok: false,
      errors: [{ code: "empty_body", message: "Markdown body must be a non-empty string." }],
    };
  }

  const normalized = text.replace(/\r\n/g, "\n");
  checkForbiddenControlChars(normalized, errors);

  const lines = normalized.split("\n");
  let fenceChar = "";
  let fenceLength = 0;
  let fenceOpenLine = 0;
  let fenceQuoteDepth = 0;
  let fenceMinIndent = 0;
  let fenceMaxCloseIndent = 3;
  let activeListIndent = 0;
  let activeListQuoteDepth = 0;
  let inGfmTable = false;
  let tableQuoteDepth = 0;
  let paragraphLines = [];
  let paragraphStartLine = 1;
  let paragraphQuoteDepth = -1;

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const proseSegments = scanParagraphInlineCode(
      paragraphLines,
      paragraphStartLine,
      options,
      errors,
    );
    for (const { lineNum, text: prose } of proseSegments) {
      const tabMatch = prose.indexOf("\\\t");
      if (tabMatch !== -1) {
        errors.push({
          code: "backslash_tab",
          line: lineNum,
          message: "Backslash followed by TAB (\\t) detected (often caused by PowerShell \\`t).",
          snippet: sanitizeSnippet(prose, tabMatch),
        });
      }
      const wrapperMatch = STRAY_BACKSLASH_WRAPPER_RE.exec(prose);
      if (wrapperMatch) {
        errors.push({
          code: "powershell_mangled_code_span",
          line: lineNum,
          message: "Stray backslash-wrapped token detected (often caused by PowerShell eating backticks in \\`...\\`).",
          snippet: sanitizeSnippet(prose, wrapperMatch.index),
        });
      }
    }
    const paragraphProse = proseSegments.map((segment) => segment.text).join("\n");
    const linkIndex = findMangledMarkdownLink(paragraphProse);
    if (linkIndex !== -1) {
      const lineOffset = paragraphProse.slice(0, linkIndex).split("\n").length - 1;
      errors.push({
        code: "mangled_markdown_link",
        line: paragraphStartLine + lineOffset,
        message: "Escaped link closer (\\]() ) detected (often caused by PowerShell double-quoted [`code`](url)).",
        snippet: sanitizeSnippet(paragraphProse.replace(/\n/g, "\\n"), linkIndex),
      });
    }
    paragraphLines = [];
    paragraphQuoteDepth = -1;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNum = i + 1;
    const container = parseFenceContainer(line);

    if (fenceChar) {
      const containerEnded =
        (fenceQuoteDepth > 0 && container.quoteDepth < fenceQuoteDepth) ||
        (fenceMinIndent > 0 &&
          container.quoteDepth === fenceQuoteDepth &&
          container.rest.trim().length > 0 &&
          container.indent < fenceMinIndent);
      if (containerEnded) {
        errors.push({
          code: "unclosed_code_fence",
          line: fenceOpenLine,
          message: `Unclosed fenced code block opened with ${fenceChar.repeat(fenceLength)}.`,
        });
        fenceChar = "";
        fenceLength = 0;
        fenceOpenLine = 0;
        fenceQuoteDepth = 0;
        fenceMinIndent = 0;
        fenceMaxCloseIndent = 3;
      } else {
        const closeFence =
          container.quoteDepth === fenceQuoteDepth &&
          container.indent <= fenceMaxCloseIndent
            ? container.rest.match(/^(`{3,}|~{3,})[ \t]*$/)
            : null;
        if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLength) {
          fenceChar = "";
          fenceLength = 0;
          fenceOpenLine = 0;
          fenceQuoteDepth = 0;
          fenceMinIndent = 0;
          fenceMaxCloseIndent = 3;
        }
        continue;
      }
    }

    const openFence = container.rest.match(/^((?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/);
    if (openFence && !(openFence[2][0] === "`" && openFence[3].includes("`"))) {
      flushParagraph();
      inGfmTable = false;
      const markerLen = openFence[1] ? openFence[1].length : 0;
      const inActiveList =
        activeListIndent > 0 &&
        container.quoteDepth === activeListQuoteDepth &&
        container.indent >= activeListIndent &&
        container.indent <= activeListIndent + 3;
      const isListContained = markerLen > 0 || inActiveList || container.indent >= 4;
      const baseIndent =
        markerLen > 0
          ? container.indent + markerLen
          : inActiveList
            ? activeListIndent
            : container.indent >= 4
              ? container.indent
              : 0;
      if (markerLen > 0) {
        activeListIndent = baseIndent;
        activeListQuoteDepth = container.quoteDepth;
      } else if (!inActiveList && container.indent < activeListIndent) {
        activeListIndent = 0;
      }
      fenceChar = openFence[2][0];
      fenceLength = openFence[2].length;
      fenceOpenLine = lineNum;
      fenceQuoteDepth = container.quoteDepth;
      fenceMinIndent = isListContained ? baseIndent : 0;
      fenceMaxCloseIndent = isListContained ? baseIndent + 3 : 3;
      continue;
    }
    if (container.rest.trim().length === 0) {
      flushParagraph();
      inGfmTable = false;
    } else {
      const listMarker = container.rest.match(/^((?:[-*+]|\d+[.)])[ \t]+)/);
      if (listMarker) {
        activeListIndent = container.indent + listMarker[1].length;
        activeListQuoteDepth = container.quoteDepth;
      } else if (
        activeListIndent > 0 &&
        (container.quoteDepth !== activeListQuoteDepth || container.indent < activeListIndent)
      ) {
        activeListIndent = 0;
      }

      const isAtxHeading = /^#{1,6}(?:[ \t]|$)/.test(container.rest);
      const compactRest = container.rest.replace(/[ \t]/g, "");
      const isThematicBreak =
        compactRest.length >= 3 &&
        (/^-+$/.test(compactRest) || /^\*+$/.test(compactRest) || /^_+$/.test(compactRest));
      const isInterruptingBlock = Boolean(listMarker) || isAtxHeading || isThematicBreak;

      const rowCells = isInterruptingBlock ? null : splitGfmTableRow(container.rest);
      if (inGfmTable && (container.quoteDepth !== tableQuoteDepth || !rowCells)) {
        inGfmTable = false;
      }
      if (!inGfmTable && rowCells && i + 1 < lines.length) {
        const nextContainer = parseFenceContainer(lines[i + 1]);
        if (
          nextContainer.quoteDepth === container.quoteDepth &&
          isGfmDelimiterRow(nextContainer.rest, rowCells.length)
        ) {
          inGfmTable = true;
          tableQuoteDepth = container.quoteDepth;
        }
      }
      if (inGfmTable && rowCells) {
        flushParagraph();
        for (const cell of rowCells) {
          if (cell.trim().length === 0) continue;
          paragraphStartLine = lineNum;
          paragraphQuoteDepth = container.quoteDepth;
          paragraphLines = [cell];
          flushParagraph();
        }
        continue;
      }

      const startsNewBlock =
        (paragraphLines.length > 0 && container.quoteDepth !== paragraphQuoteDepth) ||
        Boolean(listMarker) ||
        isAtxHeading;
      if (startsNewBlock) {
        flushParagraph();
      }
      if (paragraphLines.length === 0) {
        paragraphStartLine = lineNum;
        paragraphQuoteDepth = container.quoteDepth;
      }
      paragraphLines.push(line);
      if (isAtxHeading) {
        flushParagraph();
      }
    }
  }
  flushParagraph();

  if (fenceChar) {
    errors.push({
      code: "unclosed_code_fence",
      line: fenceOpenLine,
      message: `Unclosed fenced code block opened with ${fenceChar.repeat(fenceLength)}.`,
    });
  }

  return { ok: errors.length === 0, errors };
}

const PR_CANONICAL_ORDER = [
  "summary",
  "why & user impact",
  "changes",
  "verification",
  "reviewer notes",
  "related issues",
];
const UNFILLED_PLACEHOLDER_RE =
  /<(?:area or component|command|number|file|step (?:one|two|\d+)|expected behavior|observed behavior|verifiable condition[^>\n]*|concrete deliverable[^>\n]*)>/i;

function stripHtmlComments(text) {
  let out = "";
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("<!--", pos);
    if (start === -1) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start);
    const end = text.indexOf("-->", start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  return out;
}

function hasSubstantiveSectionContent(lines) {
  const cleaned = stripHtmlComments(lines.join("\n"));
  for (const rawLine of cleaned.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?$/.test(trimmed)) continue;
    if (/^(?:`{3,}|~{3,})[A-Za-z0-9_-]*$/.test(trimmed)) continue;
    return true;
  }
  return false;
}

export function validateDescriptionStructure(text, kind) {
  if (!VALID_STRUCTURE_KINDS.has(kind)) {
    throw new Error(`Invalid structure kind "${kind}". Expected "pr" or "issue".`);
  }
  const errors = [];
  if (typeof text !== "string" || text.trim().length === 0) {
    return {
      ok: false,
      errors: [{ code: "empty_body", message: "Markdown body must be a non-empty string." }],
    };
  }

  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const sections = [];
  let currentSection = null;
  let currentH2 = null;
  let fenceChar = "";
  let fenceLength = 0;
  let fenceQuoteDepth = 0;
  let fenceMaxCloseIndent = 3;
  let inHtmlComment = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNum = i + 1;
    const container = parseFenceContainer(line);

    if (fenceChar) {
      const closeFence =
        container.quoteDepth === fenceQuoteDepth && container.indent <= fenceMaxCloseIndent
          ? container.rest.match(/^(`{3,}|~{3,})[ \t]*$/)
          : null;
      if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLength) {
        fenceChar = "";
        fenceLength = 0;
        fenceQuoteDepth = 0;
        fenceMaxCloseIndent = 3;
      }
      if (currentSection) currentSection.lines.push(line);
      if (currentH2 && currentH2 !== currentSection) currentH2.lines.push(line);
      continue;
    }

    const openFence = container.rest.match(/^((?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/);
    if (openFence && !(openFence[2][0] === "`" && openFence[3].includes("`"))) {
      const markerLen = openFence[1] ? openFence[1].length : 0;
      fenceChar = openFence[2][0];
      fenceLength = openFence[2].length;
      fenceQuoteDepth = container.quoteDepth;
      fenceMaxCloseIndent = markerLen > 0 || container.indent >= 4 ? container.indent + markerLen + 3 : 3;
      if (currentSection) currentSection.lines.push(line);
      if (currentH2 && currentH2 !== currentSection) currentH2.lines.push(line);
      continue;
    }

    let visibleLine = "";
    let pos = 0;
    let inlineTicks = 0;
    while (pos < line.length) {
      if (inHtmlComment) {
        const closeIdx = line.indexOf("-->", pos);
        if (closeIdx === -1) {
          pos = line.length;
        } else {
          inHtmlComment = false;
          pos = closeIdx + 3;
        }
      } else if (inlineTicks > 0) {
        if (line[pos] === "`") {
          let run = 1;
          while (line[pos + run] === "`") run += 1;
          visibleLine += line.slice(pos, pos + run);
          if (run === inlineTicks) inlineTicks = 0;
          pos += run;
        } else {
          visibleLine += line[pos];
          pos += 1;
        }
      } else if (line[pos] === "`") {
        let run = 1;
        while (line[pos + run] === "`") run += 1;
        inlineTicks = run;
        visibleLine += line.slice(pos, pos + run);
        pos += run;
      } else if (line.startsWith("<!--", pos)) {
        inHtmlComment = true;
        pos += 4;
      } else {
        visibleLine += line[pos];
        pos += 1;
      }
    }
    if (visibleLine.trim().length === 0) continue;

    const headingMatch = visibleLine.match(/^(#{1,3})[ \t]+(.+?)[ \t]*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      if (level === 1) {
        errors.push({
          code: "h1_heading",
          line: lineNum,
          message: "Use ## section headings instead of # H1 headings in PR/issue descriptions.",
          snippet: sanitizeSnippet(line, 0),
        });
      }
      currentSection = { level, title, key: title.toLowerCase(), line: lineNum, lines: [] };
      sections.push(currentSection);
      if (level === 2) {
        currentH2 = currentSection;
      } else if (level === 1) {
        currentH2 = null;
      }
      continue;
    }

    const proseToCheck = visibleLine.replace(/`([^`]*)`/g, (_match, inner) =>
      UNFILLED_PLACEHOLDER_RE.test(inner.trim()) && /^<[^>\n]+>$/.test(inner.trim()) ? inner.trim() : " ",
    );
    const placeholderMatch = UNFILLED_PLACEHOLDER_RE.exec(proseToCheck);
    if (placeholderMatch) {
      errors.push({
        code: "unfilled_placeholder",
        line: lineNum,
        message: `Unfilled template placeholder "${placeholderMatch[0]}" detected.`,
        snippet: sanitizeSnippet(line, placeholderMatch.index),
      });
    }

    if (currentSection) currentSection.lines.push(visibleLine);
    if (currentH2 && currentH2 !== currentSection) currentH2.lines.push(visibleLine);
  }

  if (kind === "pr") {
    const h2Sections = sections.filter((s) => s.level === 2);
    const byKey = new Map();
    for (const section of h2Sections) {
      if (!byKey.has(section.key)) byKey.set(section.key, section);
    }

    for (const [requiredKey, displayTitle] of [
      ["summary", "Summary"],
      ["why & user impact", "Why & User Impact"],
      ["changes", "Changes"],
      ["verification", "Verification"],
      ["related issues", "Related Issues"],
    ]) {
      const found = byKey.get(requiredKey);
      if (!found) {
        errors.push({
          code: "missing_section",
          message: `PR description is missing required "## ${displayTitle}" section.`,
        });
      } else if (!hasSubstantiveSectionContent(found.lines)) {
        errors.push({
          code: "empty_section",
          line: found.line,
          message: `PR section "## ${found.title}" must not be empty.`,
        });
      }
    }

    let lastOrderIndex = -1;
    for (const section of h2Sections) {
      const orderIndex = PR_CANONICAL_ORDER.indexOf(section.key);
      if (orderIndex !== -1) {
        if (orderIndex < lastOrderIndex) {
          errors.push({
            code: "heading_order",
            line: section.line,
            message: `PR section "## ${section.title}" is out of canonical order (Summary, Why & User Impact, Changes, Verification, Reviewer Notes, Related Issues).`,
          });
        }
        lastOrderIndex = Math.max(lastOrderIndex, orderIndex);
      }
    }
  } else {
    const OPTIONAL_ISSUE_SECTIONS = new Set(["context / evidence", "out of scope"]);
    const structuredSections = sections.filter((s) => s.level === 2 || s.level === 3);
    if (structuredSections.length < 2) {
      errors.push({
        code: "missing_headings",
        message: "Issue description must use at least two ## (or ###) section headings.",
      });
    } else {
      const nonEmptyKeys = new Set();
      for (const section of structuredSections) {
        if (hasSubstantiveSectionContent(section.lines)) {
          nonEmptyKeys.add(section.key);
        } else if (!OPTIONAL_ISSUE_SECTIONS.has(section.key)) {
          errors.push({
            code: "empty_section",
            line: section.line,
            message: `Issue section "${"#".repeat(section.level)} ${section.title}" must not be empty.`,
          });
        }
      }
      const isBugShape =
        nonEmptyKeys.has("summary") &&
        nonEmptyKeys.has("steps to reproduce") &&
        nonEmptyKeys.has("expected vs. actual") &&
        nonEmptyKeys.has("acceptance criteria");
      const isFeatureOrTaskShape =
        nonEmptyKeys.has("problem") &&
        nonEmptyKeys.has("goal") &&
        nonEmptyKeys.has("proposed scope") &&
        nonEmptyKeys.has("acceptance criteria");
      if (!isBugShape && !isFeatureOrTaskShape) {
        errors.push({
          code: "missing_section",
          message:
            "Issue description must match Bug (Summary, Steps to Reproduce, Expected vs. Actual, Acceptance Criteria) or Feature/Task (Problem, Goal, Proposed Scope, Acceptance Criteria) structure.",
        });
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateTitle(title, options = {}) {
  const errors = [];
  if (typeof title !== "string" || title.trim().length === 0) {
    return {
      ok: false,
      errors: [{ code: "empty_title", message: "Title must be a non-empty string." }],
    };
  }
  if (/[\r\n]/.test(title)) {
    errors.push({ code: "multiline_title", message: "Title must be a single line." });
  }
  if ([...title].length > 72) {
    errors.push({ code: "title_too_long", message: "Keep the title to 72 characters or fewer." });
  }
  if (/[\u2013\u2014]/.test(title)) {
    errors.push({ code: "unicode_dash", message: 'Use ASCII "-" instead of an en or em dash in the title.' });
  }
  if (/(?:^|[\s=])\\(?:\s|$)/.test(title)) {
    errors.push({
      code: "mangled_backslash",
      message: "A lone backslash in the title may indicate a missing shell variable. Check the literal title.",
    });
  }
  const bodyCheck = validateMarkdownBody(title, options);
  for (const err of bodyCheck.errors) {
    if (err.code !== "empty_body") errors.push(err);
  }
  return { ok: errors.length === 0, errors };
}

export function parseGhPostArgs(argv, cwd = process.cwd()) {
  const tokens = Array.isArray(argv) ? [...argv] : [];
  if (tokens.length === 0 || tokens[0] === "--help" || tokens[0] === "-h") {
    return { help: true };
  }

  const mode = tokens[0];
  if (!VALID_MODES.has(mode)) {
    throw new Error(
      `Unknown subcommand "${mode}". Expected one of: ${[...VALID_MODES].join(", ")}.`,
    );
  }

  const args = {
    help: false,
    mode,
    host: "",
    repo: "",
    pr: 0,
    issue: 0,
    commentId: 0,
    resolveThread: "",
    reason: "completed",
    title: "",
    bodyFile: "",
    bodyStdin: false,
    dryRun: false,
    allowEscapedBackticks: false,
    verifySections: "",
  };

  const nextValue = (i, flag) => {
    if (i + 1 >= tokens.length) {
      throw new Error(`Missing value for ${flag}.`);
    }
    return tokens[i + 1];
  };

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    const flagName = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (FORBIDDEN_INLINE_FLAGS.has(flagName)) {
      throw new Error(
        `Inline ${flagName} flags are forbidden to prevent shell quoting corruption. ` +
          `Pass Markdown with --body-file <path> or pipe a single-quoted @'...'@ here-string to --body-stdin.`,
      );
    }
    if (token === "--help" || token === "-h") {
      return { help: true };
    } else if (token === "--host") {
      args.host = validateHost(nextValue(i, token));
      i += 1;
    } else if (token === "--repo" || token === "-R") {
      args.repo = nextValue(i, token).trim();
      i += 1;
    } else if (token === "--pr") {
      args.pr = parsePositiveInt(nextValue(i, token), "--pr");
      i += 1;
    } else if (token === "--issue") {
      args.issue = parsePositiveInt(nextValue(i, token), "--issue");
      i += 1;
    } else if (token === "--comment-id") {
      args.commentId = parsePositiveInt(nextValue(i, token), "--comment-id");
      i += 1;
    } else if (token === "--resolve-thread") {
      const value = nextValue(i, token).trim();
      if (!value || /\s/.test(value)) {
        throw new Error(`Invalid --resolve-thread "${value}". Expected a GitHub thread node ID.`);
      }
      args.resolveThread = value;
      i += 1;
    } else if (token === "--reason") {
      const value = nextValue(i, token).trim();
      if (!VALID_CLOSE_REASONS.has(value)) {
        throw new Error(`Invalid --reason "${value}". Expected "completed" or "not_planned".`);
      }
      args.reason = value;
      i += 1;
    } else if (token === "--title") {
      args.title = nextValue(i, token);
      if (!args.title.trim()) throw new Error("Missing value for --title.");
      i += 1;
    } else if (token === "--body-file") {
      args.bodyFile = resolve(cwd, nextValue(i, token));
      i += 1;
    } else if (token === "--body-stdin") {
      args.bodyStdin = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--allow-escaped-backticks") {
      args.allowEscapedBackticks = true;
    } else if (token === "--verify-sections") {
      const value = nextValue(i, token).trim().toLowerCase();
      if (!VALID_STRUCTURE_KINDS.has(value)) {
        throw new Error(`Invalid --verify-sections "${value}". Expected "pr" or "issue".`);
      }
      args.verifySections = value;
      i += 1;
    } else {
      throw new Error(`Unknown option "${token}".`);
    }
  }

  if (args.bodyFile && args.bodyStdin) {
    throw new Error("Pass either --body-file or --body-stdin, not both.");
  }

  const bodyRequired = mode !== "issue-close";
  if (bodyRequired && !args.bodyFile && !args.bodyStdin) {
    throw new Error(`${mode} requires --body-file <path> or --body-stdin.`);
  }

  if (mode !== "validate") {
    const origin = detectRemoteFromGit(cwd);
    args.repo = validateRepoSlug(args.repo || origin.repo);
    if (!args.host) {
      const envHost = process.env.GH_HOST?.trim();
      if (envHost) {
        args.host = validateHost(envHost);
      } else if (origin.host && origin.repo.toLowerCase() === args.repo.toLowerCase()) {
        args.host = validateHost(origin.host);
      } else {
        args.host = validateHost(githubHost());
      }
    }
  }

  if (mode === "pr-comment" && !args.pr && !args.commentId) {
    throw new Error("pr-comment requires --pr <number> (or --comment-id <id> to edit an existing comment).");
  }
  if (mode === "review-reply" && (!args.pr || !args.commentId)) {
    throw new Error("review-reply requires both --pr <number> and --comment-id <root-comment-id>.");
  }
  if (mode === "pr-body" && !args.pr) {
    throw new Error("pr-body requires --pr <number>.");
  }
  if ((mode === "issue-comment" || mode === "issue-close") && !args.issue) {
    throw new Error(`${mode} requires --issue <number>.`);
  }

  return args;
}

const RESOLVE_THREAD_MUTATION = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
    }
  }
}`;

export async function executeGhPost(args, bodyText, execFn) {
  const validateOptions = { allowEscapedBackticks: Boolean(args.allowEscapedBackticks) };
  const hasBody = bodyText !== null && bodyText !== undefined;
  const errors = [];

  if (hasBody || args.mode !== "issue-close") {
    const bodyResult = validateMarkdownBody(bodyText ?? "", validateOptions);
    if (!bodyResult.ok) errors.push(...bodyResult.errors);
    if (args.verifySections && bodyResult.ok) {
      const structureResult = validateDescriptionStructure(bodyText ?? "", args.verifySections);
      if (!structureResult.ok) errors.push(...structureResult.errors);
    }
  }
  if (args.title) {
    const titleResult = validateTitle(args.title, validateOptions);
    if (!titleResult.ok) errors.push(...titleResult.errors);
  }

  if (errors.length > 0) {
    return {
      ok: false,
      mode: args.mode,
      validated: false,
      posted: false,
      outcome: "no_effect",
      errors,
    };
  }

  if (args.mode === "validate" || args.dryRun) {
    return {
      ok: true,
      mode: args.mode,
      validated: true,
      posted: false,
      dryRun: args.mode !== "validate",
      errors: [],
    };
  }

  let client = null;
  const request =
    execFn ||
    ((input) => {
      client ??= createGitHubClient(args.host ? { host: args.host } : {});
      return client.request(input);
    });

  const dispatch = async (input) => {
    try {
      const res = await request(input);
      if (!res || !res.ok) {
        const ambiguousOutcome =
          !res ||
          res.status === 0 ||
          (typeof res.status === "number" && res.status >= 500) ||
          (res.headers !== undefined &&
            Object.keys(res.headers).length === 0 &&
            res.data == null);
        return {
          ok: false,
          unknown: ambiguousOutcome,
          status: res?.status ?? null,
          error: res?.error || `GitHub API request failed (${res?.status ?? "unknown"})`,
          data: res?.data ?? null,
        };
      }
      return { ok: true, status: res.status ?? 200, data: res.data ?? null };
    } catch (error) {
      return {
        ok: false,
        unknown: true,
        status: null,
        error: error?.message || String(error),
        data: null,
      };
    }
  };

  try {
    if (args.mode === "pr-comment") {
      const endpoint = args.commentId
        ? `repos/${args.repo}/issues/comments/${args.commentId}`
        : `repos/${args.repo}/issues/${args.pr}/comments`;
      const method = args.commentId ? "PATCH" : "POST";
      const res = await dispatch({ method, endpoint, body: { body: bodyText } });
      if (!res.ok) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: false,
          outcome: res.unknown ? "unknown" : "failed",
          status: res.status,
          error: res.error,
        };
      }
      return {
        ok: true,
        mode: args.mode,
        validated: true,
        posted: true,
        updated: Boolean(args.commentId),
        id: res.data?.id ?? args.commentId,
        url: res.data?.html_url ?? "",
      };
    }

    if (args.mode === "review-reply") {
      const res = await dispatch({
        method: "POST",
        endpoint: `repos/${args.repo}/pulls/${args.pr}/comments/${args.commentId}/replies`,
        body: { body: bodyText },
      });
      if (!res.ok) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: false,
          resolved: false,
          outcome: res.unknown ? "unknown" : "failed",
          status: res.status,
          error: res.error,
        };
      }
      const replyId = res.data?.id ?? null;
      const replyUrl = res.data?.html_url ?? "";
      if (!args.resolveThread) {
        return {
          ok: true,
          mode: args.mode,
          validated: true,
          posted: true,
          resolved: false,
          id: replyId,
          url: replyUrl,
        };
      }
      const resolveRes = await dispatch({
        kind: "graphql",
        query: RESOLVE_THREAD_MUTATION,
        variables: { threadId: args.resolveThread },
      });
      const gqlErrors = Array.isArray(resolveRes.data?.errors) ? resolveRes.data.errors : [];
      const isResolved = resolveRes.data?.data?.resolveReviewThread?.thread?.isResolved === true;
      if (!resolveRes.ok || gqlErrors.length > 0 || !isResolved) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: true,
          resolved: false,
          outcome: resolveRes.unknown ? "unknown" : "partial",
          id: replyId,
          url: replyUrl,
          error:
            gqlErrors[0]?.message ||
            resolveRes.error ||
            "Reply posted, but thread resolution was not confirmed.",
        };
      }
      return {
        ok: true,
        mode: args.mode,
        validated: true,
        posted: true,
        resolved: true,
        threadId: args.resolveThread,
        id: replyId,
        url: replyUrl,
      };
    }

    if (args.mode === "pr-body") {
      const payload = { body: bodyText };
      if (args.title) payload.title = args.title;
      const res = await dispatch({
        method: "PATCH",
        endpoint: `repos/${args.repo}/pulls/${args.pr}`,
        body: payload,
      });
      if (!res.ok) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: false,
          outcome: res.unknown ? "unknown" : "failed",
          status: res.status,
          error: res.error,
        };
      }
      return {
        ok: true,
        mode: args.mode,
        validated: true,
        posted: true,
        pr: args.pr,
        url: res.data?.html_url ?? "",
      };
    }

    if (args.mode === "issue-comment") {
      const res = await dispatch({
        method: "POST",
        endpoint: `repos/${args.repo}/issues/${args.issue}/comments`,
        body: { body: bodyText },
      });
      if (!res.ok) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: false,
          outcome: res.unknown ? "unknown" : "failed",
          status: res.status,
          error: res.error,
        };
      }
      return {
        ok: true,
        mode: args.mode,
        validated: true,
        posted: true,
        id: res.data?.id ?? null,
        url: res.data?.html_url ?? "",
      };
    }

    if (args.mode === "issue-close") {
      let commentPosted = false;
      let commentId = null;
      let commentUrl = "";
      if (hasBody) {
        const commentRes = await dispatch({
          method: "POST",
          endpoint: `repos/${args.repo}/issues/${args.issue}/comments`,
          body: { body: bodyText },
        });
        if (!commentRes.ok) {
          return {
            ok: false,
            mode: args.mode,
            validated: true,
            posted: false,
            commentPosted: false,
            closed: false,
            outcome: commentRes.unknown ? "unknown" : "failed",
            status: commentRes.status,
            error: commentRes.error,
          };
        }
        commentPosted = true;
        commentId = commentRes.data?.id ?? null;
        commentUrl = commentRes.data?.html_url ?? "";
      }

      const closeRes = await dispatch({
        method: "PATCH",
        endpoint: `repos/${args.repo}/issues/${args.issue}`,
        body: { state: "closed", state_reason: args.reason },
      });
      if (!closeRes.ok) {
        return {
          ok: false,
          mode: args.mode,
          validated: true,
          posted: commentPosted,
          commentPosted,
          commentId,
          commentUrl,
          closed: false,
          outcome: closeRes.unknown ? "unknown" : commentPosted ? "partial" : "failed",
          status: closeRes.status,
          error: closeRes.error,
        };
      }
      return {
        ok: true,
        mode: args.mode,
        validated: true,
        posted: commentPosted,
        commentPosted,
        commentId,
        commentUrl,
        closed: true,
        reason: args.reason,
        url: closeRes.data?.html_url ?? "",
      };
    }

    throw new Error(`Unsupported mode "${args.mode}".`);
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
  }
}

function usageText() {
  return [
    "Usage: node gh-post.mjs <subcommand> [options]",
    "",
    "Subcommands:",
    "  validate       Validate Markdown from --body-file or --body-stdin without posting.",
    "  pr-comment     Post (--pr <n>) or edit (--comment-id <id>) a PR conversation comment.",
    "  review-reply   Reply to an inline PR review thread (--pr <n> --comment-id <root-id> [--resolve-thread <node-id>]).",
    "  pr-body        Update a PR body (--pr <n> [--title <text>]).",
    "  issue-comment  Post an issue comment (--issue <n>).",
    "  issue-close    Close an issue (--issue <n> [--reason completed|not_planned]) with optional comment.",
    "",
    "Body input (inline --body/--comment flags are forbidden):",
    "  --body-file <path>         Read UTF-8 Markdown from a file (preferred on Windows PowerShell 5.1).",
    "  --body-stdin               Read UTF-8 Markdown from stdin (set $OutputEncoding to UTF-8 on PowerShell 5.1).",
    "",
    "Options:",
    "  --host <hostname>          GitHub host (defaults to GH_HOST, matching git origin host, or github.com).",
    "  --repo, -R <owner/repo>    GitHub repository (defaults to git origin).",
    "  --dry-run                  Validate without calling GitHub.",
    "  --title <text>             Check a title with the body (<= 72 characters, ASCII dashes); pr-body also sets it.",
    "  --allow-escaped-backticks  Allow literal \\` outside fenced code blocks (control chars still blocked).",
    "  --verify-sections <kind>   Verify required default PR or issue sections are present and filled (pr or issue).",
  ].join("\n");
}

function stripUtf8Bom(text) {
  return typeof text === "string" && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export async function runCli(argv = process.argv.slice(2), services = {}) {
  const args = parseGhPostArgs(argv, services.cwd);
  if (args.help) {
    const out = usageText();
    (services.stdout || console.log)(out);
    return { ok: true, help: true };
  }

  let bodyText = null;
  if (args.bodyFile) {
    bodyText = stripUtf8Bom((services.readFile || ((p) => readFileSync(p, "utf8")))(args.bodyFile));
  } else if (args.bodyStdin) {
    bodyText = stripUtf8Bom(
      services.readStdin ? await services.readStdin() : readFileSync(0, "utf8"),
    );
  }

  const result = await executeGhPost(args, bodyText, services.execFn);
  (services.stdout || console.log)(JSON.stringify(result, null, 2));
  if (!result.ok) {
    if (services.setExitCode) services.setExitCode(1);
    else process.exitCode = 1;
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error?.message || String(error) }, null, 2));
    process.exitCode = 1;
  });
}
