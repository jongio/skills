// scripts/new-canvas.mjs - stamp a new, working canvas extension from the kit.
//
// Copies each template's required canonical kit files and exact icon subset into
// <target>/canvas-kit/, then writes a working canvas, lazy activation manifest
// (extension.json, unless --eager or session-scoped), and per-canvas smoke test.
//
//   list (default)  one shared list (add/toggle/remove), Preact + htm, SSE live
//                   state, durable per-user storage. Edit from there.
//   data            an EXTERNAL-DATA canvas: safeFetch in handler (SSRF + timeout),
//                   a `refresh` action, captured error state, and visibility-gated
//                   auto-refresh via pollWhileVisible.
//   ai              a HOST-AI canvas: calls the Copilot app's own model from an
//                   action with `ctx.ai(...)` (silent, no keys, no history) and
//                   hands prompts to the main agent with `ctx.askAgent(...)`.
//
// Usage:
//   node scripts/new-canvas.mjs <name> [--dir <path>] [--title "Display Name"]
//                                       [--description "..."] [--template list|data|ai]
//                                       [--eager] [--force]

import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { syncKit } from "./sync-kit.mjs";
import { assertSizeBudget } from "./kit-features.mjs";
import {
  COPILOT_MANIFEST,
  EXTENSION_MJS,
  INDEX_HTML,
  README_MD,
  TEMPLATE_NOTES,
  buildExtensionManifest,
  smokeFile,
} from "./templates/shared.mjs";
import { listTemplate } from "./templates/list.mjs";
import { dataTemplate } from "./templates/data.mjs";
import { aiTemplate } from "./templates/ai.mjs";

const TEMPLATES = {
  list: listTemplate,
  data: dataTemplate,
  ai: aiTemplate,
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") args.force = true;
    else if (a === "--eager") args.eager = true;
    else if (a.startsWith("--")) args[a.slice(2)] = argv[++i];
    else args._.push(a);
  }
  return args;
}

function toTitle(name) {
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const tpl = (s, vars) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");

function htmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isSessionScopedTarget(targetPath) {
  return /(?:^|[\\/])session-state[\\/]/i.test(targetPath);
}

async function isNonEmptyDir(dir) {
  try {
    const entries = await readdir(dir);
    return entries.length > 0;
  } catch {
    return false;
  }
}

async function generatedBytes(dir) {
  let total = 0;
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else total += (await stat(path)).size;
    }
  }
  await walk(dir);
  return total;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const name = args._[0];

  if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) {
    console.error(
      "Usage: node scripts/new-canvas.mjs <name> [--dir <path>] [--title \"...\"] [--description \"...\"] [--template list|data|ai] [--eager] [--force]\n" +
        "  <name> must be kebab-case: start with a letter, then lowercase letters, digits, or hyphens."
    );
    process.exit(1);
  }

  const template = args.template || "list";
  if (!TEMPLATES[template]) {
    console.error(`Unknown --template "${template}". Use "list" (default), "data", or "ai".`);
    process.exit(1);
  }

  const title = args.title || toTitle(name);
  const description = args.description || `${title} - a canvas built on the Canvas Kit.`;
  const target = args.dir ? (isAbsolute(args.dir) ? args.dir : resolve(process.cwd(), args.dir)) : resolve(process.cwd(), name);
  const lazy = !args.eager && !isSessionScopedTarget(target);

  if (!args.force && (await isNonEmptyDir(target))) {
    console.error(`Refusing to write: ${target} already exists and is not empty (use --force).`);
    process.exit(1);
  }

  const vars = {
    name,
    titleJs: JSON.stringify(title),
    descriptionJs: JSON.stringify(description),
    titleHtml: htmlEscape(title),
    titleText: String(title).replace(/[`\r\n]/g, " "),
    descriptionText: String(description).replace(/[`\r\n]/g, " "),
    templateLabel: template,
    templateNote: TEMPLATE_NOTES[template],
    manifestLayoutLine: lazy
      ? "extension.json  lazy activation manifest (dormant until first open/action)\n"
      : "",
  };
  const t = TEMPLATES[template];

  await mkdir(join(target, "web"), { recursive: true });
  await mkdir(join(target, "test"), { recursive: true });
  await syncKit(target, t.kit);

  const createdFiles = [];
  if (lazy) {
    await writeFile(
      join(target, "extension.json"),
      buildExtensionManifest({
        id: name,
        displayName: title,
        description,
        inputSchema: t.inputSchema,
        actions: t.actions,
      })
    );
    createdFiles.push("extension.json");
  }
  await writeFile(join(target, "extension.mjs"), EXTENSION_MJS);
  await writeFile(join(target, "canvas.mjs"), tpl(t.canvas(lazy), vars));
  await writeFile(join(target, "copilot-extension.json"), tpl(COPILOT_MANIFEST, vars));
  await writeFile(join(target, "README.md"), tpl(README_MD, vars));
  await writeFile(join(target, "web", "index.html"), tpl(INDEX_HTML, vars));
  await writeFile(join(target, "web", "app.mjs"), tpl(t.app, vars));
  await writeFile(join(target, "test", "smoke.test.mjs"), smokeFile(name, t.smokeBody));
  createdFiles.push(
    "extension.mjs",
    "canvas.mjs",
    "copilot-extension.json",
    "README.md",
    "web/index.html",
    "web/app.mjs",
    "test/smoke.test.mjs",
    "canvas-kit/"
  );

  const actualBytes = await generatedBytes(target);
  assertSizeBudget(template, actualBytes, t.maxBytes);

  console.log(`Created ${template} canvas "${name}" (${lazy ? "lazy" : "eager"}) at: ${target}`);
  console.log(`Size: ${actualBytes} bytes (budget ${t.maxBytes} bytes)`);
  console.log("Files:");
  for (const f of createdFiles) console.log("  " + f);
  console.log("\nValidate it:   node test/smoke.test.mjs   (run from the canvas folder)");
  console.log("Then install:  copy the folder into .github/extensions/ (in-repo), $COPILOT_HOME/extensions/ (personal), or $COPILOT_HOME/session-state/<sessionId>/extensions/ (this session only, use --eager), then extensions_reload.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});