# Skill thumbnail prompts

How the `skills/<name>/thumbnail.png` images are generated, and the exact prompts
or deterministic recipes used, so every skill's thumbnail has reproducible
provenance.

## Primary path: Copilot `image_generation`

New catalog skill thumbnails and thumbnail updates default to Copilot's native
`image_generation` tool (`size: "1024x1024"`, `quality: "high"`, one attempt, no
automatic retry or fallback) ingested through `create-skill`:

```sh
node skills/create-skill/scripts/create-skill.mjs art <skill> \
  --provider copilot \
  --prompt "<exact prompt>" \
  --input "<temporary-repository-relative-png>" \
  --dry-run
```

Then repeat with `--approve <token>`, remove the temporary PNG, and verify with
`node skills/create-skill/scripts/create-skill.mjs check <skill> --require-art`.
This runs on bare Node with no separate API keys or SDK installs, enforces strict
1024x1024 PNG validation, and updates `<skill>`'s provenance section in place.

## Secondary path: Azure OpenAI `gpt-image-2`

Earlier skill thumbnails were generated with the **`gpt-image-2`** deployment on
Azure OpenAI (including the first batch of thumbnails in commit `e41439f`, "add
GPT Image 2 generated thumbnails for all shipped skills"). Entries marked as
deterministic placeholders use the local PNG encoder instead.

| Setting | Value |
|---|---|
| Resource | your Azure OpenAI resource (see the placeholders below) |
| Endpoint | `https://<your-aoai-resource>.openai.azure.com/` |
| Deployment | `gpt-image-2` |
| Operation | `POST /openai/deployments/gpt-image-2/images/generations` |
| api-version | `2025-04-01-preview` |
| Size | `1024x1024` |
| Quality | `high` |
| Auth | keyless: `az account get-access-token --resource https://cognitiveservices.azure.com` |
| Response | `data[0].b64_json` (decode to the PNG) |

### Reproduce

```powershell
$env:AOAI_TOKEN = az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv
$env:AOAI_ENDPOINT = "https://<your-aoai-resource>.openai.azure.com"
$env:OUT = "skills/<skill>/thumbnail.png"
$env:PROMPT = "<the prompt for this skill, see below>"
@'
import os, json, base64, urllib.request
tok=os.environ["AOAI_TOKEN"]; ep=os.environ["AOAI_ENDPOINT"].rstrip("/")
url=f"{ep}/openai/deployments/gpt-image-2/images/generations?api-version=2025-04-01-preview"
body=json.dumps({"prompt":os.environ["PROMPT"],"size":"1024x1024","n":1,"quality":"high"}).encode()
req=urllib.request.Request(url,data=body,headers={"Authorization":f"Bearer {tok}","Content-Type":"application/json"})
d=json.load(urllib.request.urlopen(req,timeout=240))
open(os.environ["OUT"],"wb").write(base64.b64decode(d["data"][0]["b64_json"]))
print("saved", os.environ["OUT"])
'@ | python -
```

The catalog site maps `skills/<skill>/thumbnail.png` to
`site/public/images/thumb-<skill>.png` through
`site/src/content/skills/<skill>.md` frontmatter. Public copies are generated
before local development and production builds.

## backlog-groom (7d6140526ca4)

- Provider: deterministic local placeholder (no network or billed request).
- Recipe: create-skill's `encodeDeterministicPlaceholderPng()`.
- Source: `skills/backlog-groom/thumbnail.png`.
- Catalog mapping: `images/thumb-backlog-groom.png`.
- SHA-256: 7d6140526ca40be2d5d16947ef02e1169fd1db733f22766d3e2e2f7e8903861a

## House style

Every thumbnail shares this visual language (hold it constant; vary only the scene and
the per-skill accent color):

- Flat vector illustration, **pure white background**, 1024x1024, centered composition.
- Clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles.
- The **GitHub Octocat** appears as a small mark somewhere in the scene.
- Green check marks for "available / done"; a coherent per-skill accent palette.
- Minimal text, crisp and professional, no photorealism.

### The recurring structure

Reviewing the shipped set, four things repeat in every one of them and are worth
stating outright, because a prompt that omits them produces an image that looks
adjacent to the catalog rather than part of it.

1. **One hero surface holds the scene.** A browser window, a console panel, a
   card, or an open folder. The subject sits inside or on that surface rather
   than floating as loose icons. `create-canvas-app` and `create-gh-pages-site`
   use a browser chrome, `dns-doctor` and `deps-doctor` a dark console,
   `naming-is-hard` a swipe card, `repo-ready` an intake box.
2. **A left-to-right or top-to-bottom transformation.** Messy or old on one
   side, resolved or current on the other, joined by arrows or dashed
   connectors: tangle to clean grid in `eli5`, drafts to published globe in
   `create-gh-pages-site`, Octocat down into the folder in `repo-ready`, amber
   to green packages in `deps-doctor`. The reader should see a direction.
3. **Status is carried by badge, not by prose.** Small circular green checks,
   an amber warning, a red problem dot. This is what survives the downscale.
4. **The Octocat is a small mark with a dotted tether**, usually upper-right,
   never the subject of the image.

### Two legitimate text treatments, and nothing in between

The set splits cleanly, and a new thumbnail should commit to one side:

- **Wordmark.** The skill's name is the artwork, set large and deliberate.
  `naming-is-hard` and `eli5` do this; the words are the product, so they earn
  the space.
- **Diagram.** No readable characters at all. Labels are faked with short
  abstract dashes and rounded pills. `create-canvas-app`,
  `create-gh-pages-site`, `repo-ready`, `dns-doctor`, and `deps-doctor` do this.

The failure mode is landing between the two: many small real labels that are
neither the hero nor abstract. The catalog card renders a 1024x1024 square,
letterboxed by `object-fit: contain` into a 16:10 box, at roughly **175 pixels**.
At that size incidental text is texture. Before committing a thumbnail,
downscale it to 175 pixels and confirm the concept still reads.

### Drawing real-world objects

Image models reliably mangle objects with branching parts. A stethoscope is the
one in this catalog: it must be a single continuous instrument with exactly two
ear tubes meeting at one Y junction and exactly one tube continuing to the chest
piece. Spell that out and add "no extra tubes, no floating or disconnected tube
segments" to the negative list, or the result grows a spare tube.

More generally, close every prompt with an explicit negative list. The
`dns-doctor` and `deps-doctor` prompts below show the pattern: bar words,
letters, numerals, fake text, photorealism, 3D, and whatever specific artifact
that scene tends to attract.

Per-skill accent: `create-canvas-app` = purple/indigo, `create-gh-pages-site` =
blue/green, `repo-ready` = GitHub green, `naming-is-hard` = rose pink + green,
`eli5` = sky blue + warm amber.
`dns-doctor` = DNS blue + health green + warning amber.
`deps-doctor` = slate graphite + warning amber to health green.
`git-tidy` = git orange + GitHub green + navy.

## Prompts

> Provenance note: the verbatim prompt strings for the first three skills were sent to
> `gpt-image-2` and were not saved at the time (only the PNGs were committed). Azure kept
> no retrievable logs (no diagnostic settings on the resource) and the originating Copilot
> session could not be re-read (its stored rows embed the base64 images and time out).
> The three descriptions below are therefore **reconstructed from the committed images**
> to capture the same intent and style. The `naming-is-hard` prompt is the **exact** text
> used. When regenerating, prefer these as the source of truth going forward.

### create-canvas-app (reconstructed)

> Flat vector illustration app thumbnail, pure white background, 1024x1024. A modern app
> builder / canvas editor window with a dark navy left sidebar containing the GitHub
> Octocat and small tool icons (grid, branch, cube), an indigo tool rail, and a light
> canvas showing a selected area chart with resize handles, a small bar-chart card, a
> dashed drop zone with a plus, a floating component card, and a checklist plus a small
> kanban of colored sticky notes. Purple and indigo palette with soft lavender, clean
> flat design, rounded corners, subtle shadows, minimal text, no photorealism.

### create-gh-pages-site (reconstructed)

> Flat vector illustration app thumbnail, pure white background, 1024x1024, centered. A
> browser window mockup on the left showing a simple site (hero image, text lines, three
> content cards, a dashed add row) with small content-block cards feeding into it, and on
> the right a cloud with a blue globe (a published site) lit by a small sun. The GitHub
> Octocat at top right connects down with a green solid arrow and a blue dashed line
> (deploy). Blue and green palette, flat design, rounded shapes, dashed guide lines,
> minimal text, no photorealism.

### repo-ready (reconstructed)

> Flat vector illustration app thumbnail, pure white background, 1024x1024, centered. A
> green open folder / intake box holding a row of five white document cards, each with a
> distinct icon (license scales, people/community, a workflow with checkmarks, an issue
> template list, and a code file), each card with a small green check badge. The GitHub
> Octocat floats above with dashed arrows pointing down into the folder, and a git-branch
> icon sits in a white circle on the front of the box. GitHub-green palette, sparkles,
> flat design, rounded shapes, minimal text, no photorealism.

### ready (source record; prompt not retained)

- Provider: not recorded with the source asset.
- Source: `skills/ready/thumbnail.png`.
- Catalog mapping: `images/thumb-ready.png`.
- SHA-256: `7d6140526ca40be2d5d16947ef02e1169fd1db733f22766d3e2e2f7e8903861a`
- The original generation prompt was not retained with the source asset or its tracked documentation, so this entry does not claim a reproducible prompt.

### naming-is-hard (exact prompt used)

> Flat vector illustration app thumbnail on a pure white background, 1024x1024, centered
> composition, clean modern rounded shapes with soft long shadows, subtle dashed guide
> lines and tiny sparkles. Theme: a playful dating app for naming a software project,
> promoting a tool called naming is hard. Center: a tilted rounded dating profile swipe
> card whose big bold headline reads the exact words 'naming is hard' on two or three
> lines, with a small heart between angle brackets logo above the words and two little
> vibe tags below them; a big soft green heart badge on the card right edge for swipe
> right to like a match, and a faint light gray X circle on the left; two more cards peek
> behind it like a deck to swipe through. Around the card, three small circular
> availability badges each with a green check mark: a globe dot com badge, the GitHub
> Octocat mark, and an at sign social handle badge. Below the card, a row of three small
> rounded verdict pills with the exact labels 'Deal Breaker' in red, 'Its Complicated' in
> amber, and 'Perfect Match' in green. Include the GitHub Octocat logo as a clean small
> mark. Palette warm rose pink and GitHub green with soft lavender accents on white,
> generous white space, crisp professional flat design, clean legible sans serif text, no
> photorealism.

### eli5 (exact prompt used)

> Flat vector illustration app thumbnail on a pure white background, 1024x1024,
> centered composition, clean modern rounded shapes with soft long shadows,
> subtle dashed guide lines and tiny sparkles. Theme: turning something
> complicated into a simple and honest explanation, promoting a tool called ELI5.
> Left third: a rounded light gray panel holding a tangled knot of overlapping
> wires, a jagged zigzag line chart and four dense unreadable gray text lines,
> representing the confusing original. Middle: a short thick amber arrow pointing
> right, with two tiny sparkles above it. Right two thirds: a rounded sky blue
> panel holding four evenly spaced white rounded tiles in a two by two grid, each
> tile carrying one simple icon and a small green check badge in its corner, in
> this order: a glowing light bulb for the big idea, two interlocking puzzle
> pieces for the familiar comparison, a small luggage style name tag for the real
> terms, and a dashed boundary line with one small amber dot for the point where
> the comparison stops working. Above the blue panel, a small rounded pill banner
> shows the exact word 'ELI5' in clean bold sans serif. Include the GitHub Octocat
> logo as a clean small mark in the top right corner, linked to the scene by a
> thin dashed guide line. Palette sky blue and warm amber with GitHub green check
> marks and soft neutral gray for the confusing side, generous white space, crisp
> professional flat design, clean legible sans serif text, no photorealism.
### dns-doctor (exact prompt used)

> Flat vector illustration app thumbnail on a pure white background, 1024x1024,
> centered composition, matching a polished GitHub developer-tools catalog.
> Create one cohesive DNS diagnostic workstation scene, not a generic icon
> panel. Center: a large dark-navy browser-style diagnostic console with rounded
> corners and soft long shadow. Inside it, show a luminous blue domain globe at
> the top branching through clean dashed routing lines to three distinct DNS
> record cards below: an A record card with a server icon, an MX record card
> with an envelope icon, and a TLS certificate card with a shield icon. Each
> record card has crisp layered details and a small status badge: two green
> checks and one amber warning. Wrap a teal stethoscope around the domain globe,
> with its chest piece becoming a blue magnifying lens inspecting the amber
> record. Add a tiny red broken-link indicator on one branch to suggest
> diagnosis without making the scene alarming. Place a small GitHub Octocat
> mark in a circular badge near the upper-right, connected to the console by a
> subtle dotted guide line. Palette: deep GitHub navy, Azure blue, teal and
> health green, amber warning, very restrained coral red. Rich but uncluttered
> flat vector detail, clean modern rounded geometry, consistent medium-weight
> outlines, subtle dashed guide lines, tiny sparkles, generous white space,
> crisp professional finish. No words, no letters, no fake text, no
> photorealism, no 3D render, no giant magnifying glass obscuring the
> composition, no ECG pulse line.

### deps-doctor (exact prompt used)

> Generated against the `gpt-image-2` deployment on `jong-image-westus3`. The
> earlier thumbnail for this skill was a dense infographic carrying roughly
> twenty separate text labels, which is unreadable at the size the catalog card
> actually renders: a 1024x1024 square is letterboxed by `object-fit: contain`
> into a 16:10 card about 175 pixels tall, so every label became texture. This
> prompt follows the `dns-doctor` pattern instead, one hero object with a few
> supporting elements and no real words anywhere, and it was verified by
> downscaling the result to 175 pixels and confirming the concept still reads.
> The stethoscope anatomy is spelled out segment by segment because the first
> generation grew a spare tube that connected to nothing.

> Flat vector illustration app thumbnail on a pure white background, 1024x1024,
> centered composition, matching a polished GitHub developer-tools catalog.
> Create one cohesive dependency health-check scene, not a dashboard of panels.
> Center: a large rounded slate-graphite console with a soft long shadow holding
> a tidy branching dependency graph built from rounded package cubes. The left
> side of the graph is a cluster of warning-amber cubes, the right side is a
> cluster of health-green cubes, and clean dashed upgrade arcs sweep from left
> to right only, never right to left, so the direction of travel is
> unmistakable. Drape one single continuous stethoscope across the lower left of
> the scene. The stethoscope has exactly two short ear tubes at the top that
> curve together and meet at one Y junction, and exactly one single tube
> continuing from that junction down to one round chest piece. The chest piece
> is a magnifying lens resting over one amber cube. Draw exactly three tube
> segments in total and nothing else: two above the Y junction and one below it.
> Every tube end must terminate either at an ear tip or at the chest piece. Give
> one green cube a small shield badge, and give one amber cube a small hourglass
> badge to suggest a release deliberately held back. Add two small green check
> badges on green cubes. Place a small GitHub Octocat mark in a circular badge
> near the upper-right, connected to the console by a subtle dotted guide line.
> Suggest any labels only as short abstract dashes and rounded pills, never as
> readable characters. Palette: slate graphite base, warning amber, health
> green, one cool blue accent on the lens, generous white space. Rich but
> uncluttered flat vector detail, clean modern rounded geometry, consistent
> medium-weight outlines, subtle dashed guide lines, tiny sparkles, crisp
> professional finish. No extra tubes, no third tube, no floating or
> disconnected tube segments, no tube that loops around the console, no
> duplicated stethoscope, no words, no letters, no numerals, no version strings,
> no fake text, no checklist rows, no pause or play icons, no cartoon mascot or
> face, no photorealism, no 3D render.

### git-tidy (exact prompt used)

> Flat vector illustration app thumbnail on a pure white background, 1024x1024,
> centered composition, matching a polished GitHub developer-tools catalog.
> Create one cohesive git repository cleanup scene, not a generic icon panel.
> Center: a clean git branch graph as rounded nodes connected by smooth curved
> lines growing from a strong navy trunk on the left. The top two branches are
> tidy and kept, each ending in a small green check badge, and one carries a
> tiny navy padlock to mean protected. Two lower stale branches are faded gray
> and dashed, gently detaching from the trunk and being swept up by a friendly
> rounded broom whose bristles are git orange, with a small dustpan collecting
> three faded branch nodes and a couple of tiny sparkles for freshness. Include
> small supporting cards near the bottom edge: a worktree folder card, a stash
> card, and a tag card, each with a subtle status dot. Place a small GitHub
> Octocat mark in a circular badge near the upper-right, connected to the scene
> by a subtle dotted guide line. Palette: deep GitHub navy, git orange, and
> health green, with soft neutral gray for the stale branches. Rich but
> uncluttered flat vector detail, clean modern rounded geometry, consistent
> medium-weight outlines, subtle dashed guide lines, tiny sparkles, generous
> white space, crisp professional finish. No words, no letters, no fake text,
> no photorealism, no 3D render.

## create-skill (f1eb662a7758)

Prompt: "Create a square 1024x1024 thumbnail for the create-skill agent workflow. Pure white background, centered flat vector illustration, clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, generous white space, crisp professional finish. Use one large cream-white browser panel as the hero surface. On the left, show three loose lavender puzzle tiles and a small amber prompt card. A dotted left-to-right connector feeds them through a coral magic-wand tool into a complete emerald skill package on the right: a tidy folder containing a document, a small test flask, and a green completion badge. Add one restrained coral, lavender, emerald, and charcoal palette. Place a small black GitHub Octocat mark in the upper-right with a dotted tether to the finished package. Diagram treatment only. No words, no letters, no numerals, no fake text, no logos other than the small Octocat, no photorealism, no 3D render, no dark background, no gradients, no extra floating objects."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: f1eb662a7758b40b53f6ff17c8af7c02d6920217e541cd746b8d7af36e8291a1

## create-skills-repo (8b9f53f50474)

Prompt: "Create a square 1024x1024 thumbnail for the create-skills-repo agent workflow. Pure white background, centered flat vector illustration, clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, generous white space, crisp professional finish. Use one large navy-outlined repository window as the hero surface. On the left, show one complete skill package entering the window. A clear left-to-right assembly path branches into an organized marketplace repository on the right with a central folder tree, five small platform connector badges, a green CI check, and a blue-green browser catalog panel. Use a restrained cobalt blue, teal green, warm amber, and charcoal palette. Place a small black GitHub Octocat mark in the upper-right with a dotted tether to the repository. Diagram treatment only. No words, no letters, no numerals, no fake text, no logos other than the small Octocat, no photorealism, no 3D render, no dark background, no gradients, no clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 8b9f53f5047451c6d08df7282ba6cc605aecf314711667cef918dd2966a3a094

## test-doctor (7d6140526ca4)

Prompt: "Create a square thumbnail for the test-doctor agent skill. Audit test correctness, coverage, reliability, and maintenance; optionally repair material gaps without gaming the suite. Use a pure white background and a centered flat vector illustration. Show one hero surface with a clear left to right transformation into a completed skill package. Use small status badges, subtle guide lines, soft shadows, and one restrained accent palette. Include a small Octocat mark with a dotted tether. Use minimal text. Keep all important details legible at card size. Output exactly 1024x1024 pixels."

Provider: placeholder
model: deterministic-local-v1
SHA-256: 7d6140526ca40be2d5d16947ef02e1169fd1db733f22766d3e2e2f7e8903861a

## test-doctor (eee52286e4e0)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One rounded dark slate diagnostic console is the hero surface. Inside it, abstract test cards transform left to right from amber warning badges and a broken branching path into an orderly teal and green grid of test cards with green check badges, linked by subtle dashed arrows. A single magnifying glass inspects a branching test path to suggest meaningful coverage rather than raw counts. A small medical cross badge on the console conveys diagnosis and repair. A tiny GitHub Octocat mark sits upper-right with a dotted tether to the console, never the subject. Teal, mint green, slate and warm amber palette. Clean modern rounded shapes, soft long shadows, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, extra floating panels, stethoscope tubes, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: eee52286e4e00b060b7bce6ace5aadca68e2263286734b6740f18bdea4bca768

## pr (da5d5e3f1686)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One rounded dark navy pull-request review panel is the hero surface. Inside it, an uncommitted code diff card and amber preflight warning badges on the left transform left to right through a checklist rail of four verification badges into a clean merged pull-request branch node with a green check badge on the right, joined by smooth dashed guide lines. A tiny GitHub Octocat mark sits upper-right with a dotted tether to the panel, never the subject. Deep navy, GitHub green, purple merge accent, and warm amber palette. Clean modern rounded shapes, soft long shadows, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, extra floating panels, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: da5d5e3f168687410a4d977f975181e907924a06fe455afb8035a6c1b4adecd4

## go (6abb40542164)

Prompt: "Flat vector illustration, pure white background, 1024x1024, centered composition. One rounded launch-control dashboard is the hero surface. Inside, a clear left-to-right workflow transforms an amber unfinished plan into a green completed repository: five large connected icon tiles show a blueprint, a test flask with checkmark, code brackets, a review magnifying glass, and a Git branch merging into a green check. Use emerald green, deep navy, pale mint, and a small amber starting accent. Clean modern rounded shapes, soft long shadows, subtle dashed connectors, tiny sparkles, plenty of white space. A small GitHub Octocat mark sits upper-right with a dotted tether to the final merge tile, never the main subject. Diagram treatment only, readable at 175 pixels. No words, letters, numerals, labels, fake text, photorealism, 3D, clutter, rockets, or floating disconnected parts."

Provider: azure-openai
model: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
delivery: Direct authenticated Azure OpenAI HTTPS response saved as a local PNG; no additional provider call during ingestion.
SHA-256: 6abb40542164c5e4c0843b3e79046a4d57e1c1232f006557aa137a71a48f884d

## retro (0484ad91bd4d)

Prompt: "Create a polished flat vector diagram thumbnail for a session retrospective agent skill. Exactly 1024x1024 pixels, pure white background, centered composition, generous white margins. One large rounded navy workspace panel holds the whole scene. Within the panel, show a clear left-to-right transformation: on the left, three overlapping conversation cards with abstract dash marks and one small amber unresolved badge; in the center, a large teal circular review arrow surrounding a magnifying glass over a checklist; on the right, a neatly aligned completed checklist with green circular check badges and a small improved skill card with an upward arrow. Along the lower edge, show a simple branching line tidying into a single preserved green path, with a tiny shield badge to suggest safe cleanup. Use teal and soft indigo accents, restrained warm amber only for unfinished items, rounded modern shapes, soft long shadows, subtle dashed guide lines, and two tiny sparkles. Include a small GitHub Octocat mark in the upper-right of the hero panel with a dotted tether, never as the main subject. Make the review-to-completion transformation legible when reduced to 175 pixels. Diagram treatment only: no words, letters, numerals, readable characters, fake text, captions, logos other than the small Octocat mark, photorealism, 3D rendering, clutter, destructive trash imagery, or floating disconnected branches."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 0484ad91bd4dd73793e42f8ec09b58f3158b7c8b201601ed1e0b1e629974a230

## doc-doctor (f19845f36ba1)

Prompt: "Flat vector illustration, pure white background, exactly 1024x1024, centered composition for a documentation doctor agent skill. One large rounded dark-navy documentation editor window is the hero surface. Inside it, show a clear left-to-right transformation: on the left, slightly misaligned document cards with abstract text dashes, an amber warning badge and a broken chain-link icon; a simple cyan arrow leads to the right, where a tidy open documentation booklet aligns with a compact code panel, joined by a repaired chain link and three small circular green check badges. A large simple magnifying glass over the booklet signals careful accuracy checking; a small mint medical cross is a subtle secondary cue, not a logo. Use teal and sky-blue accents with health green and restrained amber, clean modern rounded shapes, soft long shadows, a few subtle dashed guide lines and tiny sparkles. Place a small black GitHub Octocat mark at the upper right connected to the editor by one dotted tether; it is never the main subject. Diagram treatment: no readable text; document labels are short abstract dashes and rounded pills. Strong simple silhouettes, generous white space, crisp professional composition readable when downscaled to 175 pixels. Negative list: no words, letters, numerals, fake readable labels, watermarks, photorealism, 3D rendering, clutter, extra magnifying glasses, stethoscope tubes, or floating disconnected objects."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: f19845f36ba138e723b42b32710dda6c31c43cb61e6fccfa98728b8c29bfd3a7

## backlog-groom (1ae794eaa4b8)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One rounded dark-slate planning console is the hero surface. On its left, two small repository trays feed scattered issue cards into a neat prioritized backlog on the right. A magnifying lens inspects one card with a tiny code-branch symbol and an evidence checkmark. Delicate dependency connectors link a few cards; an optional small board panel sits beside the backlog. Preserve visible amber pending cards among teal and green verified cards: organized work does not mean all work is complete. A small GitHub Octocat mark appears on the console. Modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, teal and amber accents, minimal text, crisp professional artwork, no photorealism."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 1ae794eaa4b8fe3e9f40fb030df0f26e49997237470b08049f84d18751d7f5c4

## refactor (6592e89245fe)

Prompt: "Flat vector illustration, pure white background, 1024x1024, centered composition. One large rounded code-editor panel holds a left-to-right transformation: tangled abstract indigo code blocks on the left become three clean organized tiers of teal blocks on the right, joined by a short dashed arrow. A prominent three-position stepped selector beneath the panel conveys choosing refactoring depth, with only the first position highlighted. A small shield with a green check sits at the transformation boundary to convey preserved behavior. A small GitHub Octocat mark at upper right connects to the panel with a dotted tether. Indigo, teal and soft lavender palette, clean modern rounded shapes, soft long shadows, tiny sparkles. Strong simple silhouette legible at 175 pixels. Diagram treatment only: abstract short dashes and rounded pills, no readable text. No words, letters, numerals, fake text, photorealism, 3D, extra panels, deletion symbols or feature removal imagery."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 6592e89245fe8d81386de6b03fd26bd3a6111b36e0a6e8da4c8f32ce01646601

## skill-doctor (8534a4def647)

Prompt: "Flat vector illustration, pure white background, 1024x1024, centered composition. One large rounded dark navy console panel is the hero surface. Inside, on the left, a short stack of session cards with abstract dash marks and small amber warning badges flows through a teal stethoscope-shaped inspection loop into two tiny crisp skill cards with green check badges on the right. A subtle violet branch connector leads to a green pull-request badge. Show a small clock with a circular check badge to suggest skipping already inspected sessions. Clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, teal and violet accent palette. A tiny GitHub Octocat mark sits upper-right with a dotted tether to the panel. Diagram treatment only: no readable text, letters, numbers, or labels. Professional, minimal, clear at thumbnail size, no photorealism."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 8534a4def6471e615015c6c0f93e64eb82ff2e180cb78c0858550cf0d1937d5e

## ci-doctor (08baa9ed97ba)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-navy CI pipeline console panel is the hero surface. Inside it, show a clear left-to-right transformation: on the left, a workflow pipeline node with a coral-red failure dot and a small amber alert bell badge branches down into an isolated git worktree folder card with a teal repair wrench badge in the center, then merges back up on the right into three sleek parallel workflow nodes with circular green check badges and a speed gauge icon. A subtle cyan radar pulse ring around the center node suggests continuous zero-token background monitoring. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the console, never the main subject. Deep navy, electric cyan, health green, and warm amber palette; clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, cartoon dog mascot, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 08baa9ed97ba72f128d1d1051119960d7eef89f4fdc8d4a466e5da6ad3c837c9

## create-session-board-canvas (31a1df78de87)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-navy session-board canvas window is the hero surface. Inside it, show a clear left-to-right transformation: on the left, a compact plan card with abstract dash lines and a small amber blocker badge connects via smooth dashed guide lines into a clean three-column kanban board on the right with pending amber cards, active cyan task cards with tiny agent node badges, and completed emerald-green task cards with circular green check badges, topped by a sleek segmented progress bar and a green pull-request merge badge. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the canvas window, never the main subject. Deep navy, cyan-indigo, emerald health green, and warm amber palette; clean modern rounded shapes, soft long shadows, subtle dashed connectors, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, percentages, fake text, photorealism, 3D, extra floating windows, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 31a1df78de87f12500b7648dc4e15392a0060e580b10641a7127bea2727d12ab

## session-statusline (540b36af8d3f)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-slate terminal window with a prominent bottom statusline footer bar is the hero surface. Inside it, show a clear left-to-right transformation: on the left, cluttered stale status pills with an amber warning dot are swept away through a subtle dashed filter arc into a clean, organized session footer bar on the right holding four distinct color-coded rounded pills in sky blue, health green with a circular check badge, warm amber, and soft violet, while a tidy git-branch and pull-request card above the footer carries a small green shield badge to show that clearing pills preserves underlying work. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the terminal window, never the main subject. Dark slate navy, sky blue, health green, warm amber, and soft violet palette; clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, trash cans, destructive imagery, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 540b36af8d3f05e61f14db979615ce69c708166d44da55bf6e8cd43198d97eaa

## repo-maintain (1e37bce680c1)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-navy repository maintenance orchestrator console panel is the hero surface. Inside it, show a clear left-to-right transformation: on the left, a vertical stack of four diagnostic cards with amber warning dots for dependencies, security shield, code blocks, and test flask feeds through smooth dashed guide lines into a central rolling git-branch loop with a teal gear badge, then resolves on the right into a clean consolidated pull-request merge card topped by a large emerald circular health gauge ring and three circular green check badges. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the console, never the main subject. Deep navy, teal, emerald health green, and warm amber palette; clean modern rounded shapes, soft long shadows, subtle dashed connectors, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, percentages, fake text, photorealism, 3D, extra floating windows, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 1e37bce680c189b3f4c67cdd34c31b1e58a5b9f6f9ed639a9ba7e33145b84085

## eval-doctor (164732b18954)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-slate AI evaluation diagnostic console panel is the hero surface. Inside it, show a clear left-to-right transformation: on the left, two prompt and skill cards with abstract dash lines and an amber warning badge pass through a central violet-and-teal balance scale and magnifying lens representing deterministic grading, then emerge on the right as three aligned evaluation scorecard tiles with circular green check badges, a segmented pass-rate bar, and a small locked CI shield badge. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the console, never the main subject. Dark slate, electric teal, soft violet, emerald health green, and warm amber palette; clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, stethoscope tubes, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 164732b189546879f9b0f916c697c4ab3dfd7497b1bc5c6885f9884e2b1a7b90

## secops-doctor (7c322d72368e)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-navy security diagnostic console panel is the hero surface. Inside it, show a clear left-to-right transformation: on the left, three exposed infrastructure cards showing an unlocked key icon, a container cube with an amber warning badge, and a workflow node with a coral alert dot pass through a central cyan radar scanner and defensive shield barrier, transforming on the right into a hardened vault card, a locked container cube, and a cloud edge shield each carrying a circular green check badge, plus a subtle cloaked stealth-shield icon. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the console, never the main subject. Deep GitHub navy, electric cyan, emerald health green, warm amber, and restrained coral palette; clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, fake text, photorealism, 3D, skull icons, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: 7c322d72368e439ca1b1bd8fccb3fecb6e814a72d45a66a3c28a56c5835f591d

## release-doctor (d0064a410357)

Prompt: "Flat vector illustration on a pure white background, 1024x1024, centered composition. One large rounded dark-navy release readiness console panel is the hero surface. Inside it, show a clear left-to-right transformation: on the left, a git commit timeline with three commit nodes and a stack of slightly misaligned manifest file cards with an amber warning badge flow through a central teal alignment bracket and magnifying glass, resolving on the right into a synchronized stack of manifest cards with circular green check badges and a polished emerald release tag badge with a small package box icon. Place a small GitHub Octocat mark in the upper-right with a dotted tether to the console, never the main subject. Deep navy, teal, emerald health green, and warm amber palette; clean modern rounded shapes, soft long shadows, subtle dashed guide lines, tiny sparkles, strong silhouette legible at 175 pixels. Diagram treatment only: abstract dashes and rounded pills instead of labels. No words, letters, numerals, version strings, fake text, photorealism, 3D, rockets, or clutter."

Provider: azure-openai
model: gpt-image-2
deployment: gpt-image-2
endpoint: https://jong-image-westus3.openai.azure.com
apiVersion: 2025-04-01-preview
SHA-256: d0064a4103571a1886395552f201d292cda6fef3b7dafad7169dc4861de9c07b

## diff (a18badbcc255)

Prompt: "Flat vector illustration on a pure white background, square 1:1 aspect ratio (1024x1024 pixels), centered composition with generous white margins top and bottom. One large wide rounded dark-navy (#0f1b33) canvas window with a soft drop shadow is the single hero surface. A small dark-navy circular GitHub Octocat mark sits in the upper-right white margin above the window, connected down to the top-right edge of the dark-navy window by a neat dark dotted L-shaped tether line, never the main subject. Inside the dark-navy window, show a crisp left-to-right workflow for a side-by-side diff viewer and inline review handoff: on the far left, a narrow file-tree sidebar column with four rounded file pills and tiny green viewed dots; in the center-left, a sleek side-by-side two-column split diff panel topped by a compact two-pill toggle bar, with coral-red deletion rows on the left pane, emerald-green addition rows on the right pane, and two glowing warm-amber inline comment cards anchored directly under a diff hunk with speech-bubble icons and abstract rounded bars; from those inline comment cards, crisp dashed arrow connectors flow rightward into a rounded review-handoff card on the right containing a cyan robot-agent badge and three glowing emerald-green circular checkmark badges showing addressed feedback. Deep navy, emerald green, coral red, warm amber, electric cyan, and soft violet palette; clean modern rounded vector shapes, subtle inner borders, tiny four-point star sparkles inside the dark panel, strong simple silhouette clearly legible when scaled down to 175 pixels. Strict diagram treatment only: abstract short rounded bars and pills instead of code or text. Absolutely no words, no letters, no numerals, no readable labels, no fake text, no watermarks, no photorealism, no 3D rendering, and no clutter."

Provider: github-copilot-image-generation
model: gpt-image-2
delivery: Generated via Copilot App image_generation tool and resampled with Lanczos-3 from 1254x1254 to strict 1024x1024 RGB PNG
SHA-256: a18badbcc255e09503924dc5d62ef1b4c63a45e15daae113ace8f13f6b62ae14

## gut-check (5b5b6fc3e08a)

Prompt: "Flat vector illustration app thumbnail on a pure white background, 1024x1024, centered composition, clean modern rounded shapes with soft long shadows, subtle dashed guide lines, and tiny sparkles. Theme: a pre-code first-principles design gut-check turning an awkward cluttered detour into a clean direct design. Center hero surface: a rounded crisp slate-navy decision card holding a clear left-to-right diagram. On the left half inside a soft muted-gray zone: a tangled detour path with a crooked coral-amber arrow looping awkwardly into a crowded box marked with a small red dot and an amber warning badge. In the middle: a clean bright teal compass-and-prism emblem with a bold teal arrow pointing right and two tiny sparkles. On the right half inside a clean white panel with a soft teal tint: a single straight direct path leading cleanly to a prominent bright GitHub-green circular checkmark badge and a crisp rounded target card. Along the bottom of the hero card: three neat small circular status badges in a row (bright green check, warm amber question dot, coral-red stop dot). In the top right corner outside the card: the GitHub Octocat logo as a clean small mark linked to the hero card by a thin dotted tether line. Cohesive palette of deep teal, slate navy, warm coral-amber, and GitHub green on pure white with generous white space, clean flat vector design, legible at small icon size. Strictly diagram style: no words, no letters, no numerals, no readable labels, no fake text, no photorealism, no 3D effects, no disconnected fragments."

Provider: copilot-image-generation
model: copilot-image-generation
delivery: Copilot image_generation tool
SHA-256: 5b5b6fc3e08a62e776dcc2484bae9a680203d11887be7bd7b9219e371459097d

## project-setup (7d6140526ca4)

- Provider: deterministic local placeholder (no network or billed request).
- Recipe: create-skill's `encodeDeterministicPlaceholderPng()`.
- Source: `skills/project-setup/thumbnail.png`.
- Catalog mapping: `images/thumb-project-setup.png`.
- SHA-256: 7d6140526ca40be2d5d16947ef02e1169fd1db733f22766d3e2e2f7e8903861a

## queue (7d6140526ca4)

- Provider: deterministic local placeholder (no network or billed request).
- Recipe: create-skill's `encodeDeterministicPlaceholderPng()`.
- Source: `skills/queue/thumbnail.png`.
- Catalog mapping: `images/thumb-queue.png`.
- SHA-256: 7d6140526ca40be2d5d16947ef02e1169fd1db733f22766d3e2e2f7e8903861a

## interview (42427fd82c72)

Prompt: "Flat vector illustration on a pure white background, square 1:1 aspect ratio (1024x1024 pixels), centered composition with generous white margins. One large rounded dark-navy (#0f1b33) decision-workspace panel with a soft drop shadow is the single hero surface. A small dark-navy circular GitHub Octocat mark sits in the upper-right white margin above the panel, connected down to the top-right edge of the panel by a neat dark dotted tether line, never the main subject. Inside the dark-navy panel, show a clear left-to-right transformation for an interactive decision interview: on the left, three slightly staggered speech-bubble and document cards with abstract rounded bars and warm-amber circular question-mark badges representing open questions and ambiguities; dashed guide lines lead into the center, where a sleek tradeoff comparison card holds a small cyan balance-scale icon above three stacked ranked option pills, with the top option pill highlighted in glowing cyan with a small star badge and tiny emerald-green plus and coral minus bars representing pros and cons; from the highlighted option, a crisp dashed arrow flows rightward into a clean Decision Log card on the right showing three aligned rows each marked with a glowing circular emerald-green checkmark badge. Deep navy, electric cyan, soft indigo, emerald health green, warm amber, and restrained coral palette; clean modern rounded vector shapes, soft long shadows, subtle dashed connectors, tiny four-point sparkles, strong simple silhouette clearly legible when downscaled to 175 pixels. Strict diagram treatment only: abstract short rounded bars and pills instead of text. Absolutely no words, no letters, no numerals, no readable labels, no fake text, no watermarks, no photorealism, no 3D rendering, and no clutter."

Provider: copilot-image-generation
model: copilot-image-generation
delivery: Copilot image_generation tool
SHA-256: 42427fd82c725c5a487c0e3b9a634c07667c0b06fce08c99c6cbfffd816bce26

## network-doctor (00e406eca55c)

Prompt: "Flat vector illustration app thumbnail on a pure white background, 1024x1024, centered composition with generous white space, matching a polished GitHub developer-tools catalog. One large rounded dark-navy (#0f1b33) network diagnostic console panel with a soft long shadow is the single hero surface. Inside the dark-navy console, show a clear left-to-right transformation: on the left, a crowded cluster of overlapping warm-amber and soft-coral Wi-Fi signal waves above a compact router card marked with a small amber warning badge and a broken dashed mesh link; in the center, a crisp bright-teal channel-tuning prism and magnifying lens with a clean dashed arrow pointing right and two tiny four-point sparkles; on the right, three tidy non-overlapping emerald-green and cyan Wi-Fi signal arcs radiating cleanly from a balanced router and mesh access-point node pair, accompanied by two bright circular GitHub-green checkmark badges and one small teal compatibility shield badge. Place a small dark-navy GitHub Octocat mark in a circular badge in the upper-right white margin outside the console, connected to the top-right edge of the console by a subtle dotted tether line, never the main subject. Palette: deep GitHub navy, electric teal and cyan, emerald health green, warm amber, and very restrained coral accent on pure white. Clean modern rounded flat vector geometry, consistent medium-weight outlines, subtle dashed guide lines, strong simple silhouette legible when downscaled to 175 pixels. Strict diagram treatment only: suggest any UI details only as short abstract dashes and rounded pills. No words, no letters, no numerals, no fake text, no percentages, no logos other than the small Octocat, no stethoscope tubes, no photorealism, no 3D render, no dark background outside the console, and no clutter."

Provider: copilot-image-generation
model: copilot-image-generation
delivery: Copilot image_generation tool
SHA-256: 00e406eca55cdc3c361bccb03031ccecf8d3d5ce07e69a9962ad33638d8012c4
