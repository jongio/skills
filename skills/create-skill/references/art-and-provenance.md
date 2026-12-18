# Art and provenance

Every art path returns one 1024x1024 PNG Buffer plus non-secret provenance. Providers never write
files directly.

## Providers and network boundaries

| Provider | Execution | Model | Redirects | Retries |
| --- | --- | --- | --- | --- |
| Copilot image generation (`copilot`) | Host `image_generation` tool, ingested via repository-relative PNG | `copilot-image-generation` | Managed by host | Zero automatic retries |
| Azure OpenAI (`azure-openai`) | Exact configured `https://<resource>.openai.azure.com` origin | `gpt-image-2` | Disabled | Zero |
| OpenAI Images (`openai`) | Exact `https://api.openai.com` origin | `gpt-image-2` by default | Disabled | Zero |
| Placeholder (`placeholder`) | Local deterministic encoder | `deterministic-local-v1` | Not applicable | Not applicable |

Use Copilot's native `image_generation` tool (`copilot`) by default for real catalog skills and
thumbnail updates whenever available; it requires no separate API keys or SDK installs in
`create-skill` and flows through the same strict 1024x1024 PNG validator and provenance writer via
`--provider copilot --input <repository-relative PNG>`. Reserve the deterministic placeholder for
initial offline scaffolding, `fixture` mode, or explicit `--provider placeholder` opt-outs.
Azure uses `DefaultAzureCredential` and the Cognitive Services scope. OpenAI uses
`OPENAI_API_KEY`. Credential values never enter action previews or provenance.

## Custom workflows

Custom means any user-described provider and delivery workflow. It is not a shell-command hook.
The agent converts the description into exact non-secret tool, API, browser, attachment, storage,
or human handoff steps and obtains single-use approval. The resulting file must be delivered inside
the repository as a regular file. The CLI does not follow symlinks or accept absolute paths.

## PNG acceptance

The validator enforces:

- PNG signature and bounded total size.
- One 13-byte IHDR first and an empty IEND last.
- At least one consecutive IDAT sequence.
- CRC for every chunk and complete chunk bounds.
- Exactly 1024x1024 pixels.
- Valid color type and bit depth.
- Standard compression and filtering with no interlace.
- A bounded zlib stream with the exact raster length and valid row filters.
- No trailing bytes.
- No ancillary or metadata chunks except one non-empty C2PA Content Credentials
  `caBX` chunk, one optional valid `pHYs` chunk, and one optional valid `sBIT`
  chunk before image data.

Any failure rejects the entire result before either thumbnail path changes. There is no image
repair, conversion, retry, or provider fallback.

## Provenance

When `docs/thumbnail-prompts.md` exists, each accepted image records its exact prompt, provider,
model or method, endpoint origin when relevant, delivery description, and SHA-256 digest under a
per-skill `## <skill-name> (<short-hash>)` section. Registration adds a section for every new skill
even when another skill shares the same placeholder SHA-256, and replacing a skill's thumbnail via
`create-skill art` updates that skill's existing section in place without leaving duplicate
headings. Fields whose names suggest tokens, passwords, cookies, authorization, secrets, or API
keys are rejected.
