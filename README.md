# Better Proposals CLI

## Install

### macOS / Linux

```bash
curl -fsSL https://betterproposals.io/cli-install | bash
```

### Windows (PowerShell)

```powershell
iwr https://betterproposals.io/cli-install-windows | iex
```

---

## Install from source

⚠️ Not needed if you installed the CLI via the `curl/iwr` command above. ⚠️

### Install from local source code

Requires [Bun](https://bun.com) v1.3+.

```bash
bun install
bun link
```

`bun link` registers the package globally so the `betterproposals` binary is available anywhere in your shell.

### Run from local source code without installing

Requires [Bun](https://bun.com) v1.3+.

```bash
bun src/stdio/index.js <command>
```

## MCP (AI Agent Integration)

The CLI includes an MCP server that exposes all Better Proposals functionality as tools to AI agents (Claude, Antigravity, Cursor, etc.).

### Setup

1. Authenticate first:
```bash
betterproposals login
```

2. Register the MCP server with your agent:
```bash
betterproposals mcp install claude-code
betterproposals mcp install claude-desktop
betterproposals mcp install cursor
betterproposals mcp install antigravity
```

The `gemini` target still works for enterprise and API-key users of the old Gemini CLI, but it is deprecated: Google retired Gemini CLI for personal accounts in favour of Antigravity CLI (`agy`).

3. Restart your agent app. It will now have access to all Better Proposals tools.

To remove the registration:
```bash
betterproposals mcp uninstall <target>
```

### Hosted server

Claude and other AI apps can also connect without the CLI, to the hosted MCP server at `https://mcp.betterproposals.io/mcp`. Only account admins on the Premium or Enterprise plan can connect, from Integrations > AI in Better Proposals. It has the same tools as the local server.

### What the tools can do

Most tools only read your account: documents, templates, content library, companies, currencies, settings, brand, merge tags and Nudge campaigns, to-dos and stats. Some tools change data, and AI apps that support it ask you before running them.

**Create and edit**

- Create documents, covers, companies and document types.
- Edit document content, covers and pricing, and add blocks, sections and pricing tables from your content library.
- Create, rename, copy and edit [Nudge](#nudge) campaigns and their emails, and assign campaigns to documents and templates.

**Publish and change access**

- `documents_links` makes a personal link for each recipient of a document, so you can deliver the document yourself. It saves the recipients as document contacts and counts as a send toward your plan's monthly sending limit. It sends no email.
- `documents_links` can also set or remove the document's password.

**Delete and remove**

- `nudge_campaigns_delete` deletes a Nudge campaign, and can also remove it from every document and template it is assigned to.
- `nudge_emails_delete` deletes an email from a Nudge campaign, together with its follow-ups still waiting to be sent.
- `documents_block_pricing` can delete pricing tables and line items from a document.
- `documents_edit` replaces a document's contacts when new contacts are given (contacts who already signed are kept).
- `documents_nudge_unassign` and `templates_nudge_unassign` remove a campaign from a document or template; `nudge_runs_stop` stops the follow-ups for a contact; `nudge_actions_skip` skips a follow-up email.

No tool deletes documents, templates or contacts who signed.

**What it cannot do**

- It sends no email. Nudge gets each follow-up email ready; you send it from your own email app, and `nudge_actions_mark_sent` only records that you did.
- It takes no payments and changes no billing, users or permissions.

## Llama (self-hosted models)

For Llama models (e.g. a `qwen3.5:2b` small model) the CLI ships its own agent loop instead of relying on a host app. It speaks to any Ollama-compatible `/api/chat` endpoint, advertises all Better Proposals tools via the `tools` field, and dispatches the model's `tool_calls` against the same handlers the MCP server uses.

Configure the endpoint with env vars (override per-invocation with `--endpoint` / `--model`):

```bash
export BETTERPROPOSALS_LLAMA_URL="http://llama-host:11434/api/chat"
export BETTERPROPOSALS_LLAMA_MODEL="qwen3.5:2b"
```

Then send a natural-language prompt:

```bash
betterproposals ai "How many documents have I sent today?"
```

For programmatic use (e.g. the web-app shell), `--json` returns the response plus a structured trace of every tool call:

```bash
betterproposals ai "List the last 3 templates I created" --json
```

### OpenRouter (cloud) mode

Both `ai` and `ask` can run the agent LLM on [OpenRouter](https://openrouter.ai) instead of local Ollama — useful when you don't have a GPU box handy or want a stronger model. Add `--openrouter`:

```bash
cp .env.example .env          # then put your key in .env
# OPENROUTER_API_KEY=sk-or-...

betterproposals ai "How many documents have I sent today?" --openrouter
```

Bun auto-loads `.env`, so no extra tooling is needed. The key can also be supplied via the `OPENROUTER_API_KEY` environment variable directly.

In OpenRouter mode **every stage** runs in the cloud — no local Ollama is required at all. Default models per stage:

| Stage | Local Ollama | OpenRouter |
|-------|--------------|------------|
| `ai` agent | `qwen3.5:2b` | `qwen/qwen3.5-9b` |
| `ask` translation (both directions) | `hy-chat-translator-in/out` | `deepseek/deepseek-v4-flash` |
| `ask` triage + article embeddings | `nomic-embed-text` | `openai/text-embedding-3-small` |
| `ask` article reranker (general path, top-K) | off | `deepseek/deepseek-v4-flash` |
| `ask` intent gate (MCP-vs-general) | `qwen3.5:2b` | `deepseek/deepseek-v4-flash` |
| `ask` MCP agent — simple | `qwen3.5:2b` | `deepseek/deepseek-v4-flash` |
| `ask` MCP agent — medium | `qwen3.5:4b` | `deepseek/deepseek-v4-pro` |
| `ask` MCP agent — complex | `qwen3.5:9b` | `qwen/qwen3.7-plus` |

Override any of these with `--model` (ai), `--mcp-model` / `--mcp-tier` (ask agent), `--translator-in` / `--translator-out` (ask translation), or `--embed-model` (ask triage/articles).

The custom local translator models (`hy-chat-translator-*`, built from `ali6parmak/hy-mt1.5`) can't run on the cloud, so in OpenRouter mode their Modelfile system prompts are sent in-request to `deepseek/deepseek-v4-flash` instead. Embedding caches are keyed by model name, so the 768-dim local (`nomic`) and 1536-dim cloud (`text-embedding-3-small`) vectors never collide — switching providers back and forth doesn't force a recompute.

### Multi-turn conversations

Each `betterproposals ai` invocation is its own process and would otherwise start fresh. Pass `--session <id>` to persist conversation history under that ID so follow-up turns retain context:

```bash
betterproposals ai "How many sent documents do I have?" --session user-42-conv-7
betterproposals ai "And how many were paid?"            --session user-42-conv-7
```

History is stored at `~/.betterproposals/sessions/<id>.json` (the system prompt is regenerated each run so the date stays current). The persisted history is capped at 40 messages — older turns are dropped first; override with `BETTERPROPOSALS_LLAMA_MAX_SESSION_MESSAGES`. To start a fresh chat, use a new ID or delete the file.

### Tool-result handling

Raw API responses can be huge (a single sent-proposals list is ~270 KB of JSON), which overwhelms small/local models and causes them to mistake the data for user input. To prevent this, the agent:

1. **Projects each tool result to key fields only** — drops nested noise like `PriceTables`, `Contacts`, full `Description`/`Preview` URLs, audit metadata, and HTML markup.
2. **Caps array results** at `--max-tool-items` (default 25, newest-first preserved).
3. **Saves the full raw JSON** to `<tmp>/betterproposals-ai/<pid>-<ts>/<NNN>-<tool>.json` so it's still inspectable for debugging or the web-app UI — but never enters the model's context.

The slim result fed back to the model includes a `_note` field describing what was projected and where the raw data lives.

## Triage + multilingual (`ask`)

`ask` is the production entry point. Most user prompts split into two patterns: **how-to questions** ("how do I add a price table?") and **data lookups** ("how many sent today?"). The first kind can be answered for free by pointing at the right help article; the second needs the agent loop and a real LLM. `ask` decides which path automatically.

```bash
betterproposals ask "Quante proposte ho inviato oggi?"
```

### Pipeline

1. **Language detection + translate-in** — converts the prompt to English (and remembers the source language for the response).
   - *Ollama:* `franc-min` (pure JS, no model) detects the language, then `hy-chat-translator-in` (fine-tuned `ali6parmak/hy-mt1.5`) translates if it isn't English.
   - *OpenRouter:* a single `deepseek/deepseek-v4-flash` call returns `{lang, english}` together. This is far more robust than franc on short text — franc mislabels e.g. "create a proposal about a coffee shop" as Romanian, which previously caused the whole answer to come back in the wrong language.
2. **Triage (cosine first pass)** — the English prompt is embedded (`nomic-embed-text` local / `openai/text-embedding-3-small` cloud) and compared against two anchor sets (general help vs MCP-actionable) via cosine similarity. Anchor embeddings are cached per model under `~/.betterproposals/`.
3. **Intent gate (complementary step)** — cosine can't separate *"how do I create a proposal"* (how-to → general) from *"create a proposal"* (action → MCP); the anchors are lexically near and scores land within a few hundredths. So whenever cosine picks **general**, a fast LLM (`qwen3.5:2b` local / `deepseek/deepseek-v4-flash` cloud) re-checks intent with an **MCP-priority bias** and flips to MCP if the message is really a command or data query. Instructional phrasing ("how do I…", "where do I…") stays general. Recent `--session` turns are fed in so follow-ups like *"yes, set the tax to 21%"* are understood in context and stay on the data path.
4. **Route**:
   - **General path** — *no agent LLM*. The English prompt is embedded once more and compared against the ~150 help-center articles (`src/stdio/data/help-articles.json`) by cosine similarity; the top-5 candidates are then reranked by a small LLM on OpenRouter (`deepseek/deepseek-v4-flash`, off locally) so questions whose lexical top-1 is wrong still get the best article (e.g. "Indian rupees — how do I set them?" picks "Finance settings" over the cosine winner "Using quantities"). Disable with `--no-reranker`.
   - **MCP path** — tiered escalation based on prompt complexity (`simple` / `medium` / `complex`). The model behind each tier depends on the provider — see the [OpenRouter table](#openrouter-cloud-mode). Complexity is computed deterministically from prompt length, multi-step conjunctions, aggregation words, comparison words, and time ranges — no LLM call needed to pick the tier. Override with `--mcp-tier` or `--mcp-model`.
5. **Translate-out** — translates the English response back to the user's language (`hy-chat-translator-out` local / `deepseek/deepseek-v4-flash` cloud). **URLs are masked as `[[URL0]]` placeholders before translation and spliced back afterwards** so help-article links never get mangled (without this, `/en/articles/4984101-using-pricing-tables` would be "translated" into a non-existent `/it/articles/...` URL).

### Required setup

### Session pinning (`--session`)

When a `--session <id>` is passed:

- **Detected language is pinned** — the language from the first turn is reused for every subsequent turn in the session, so the language can't drift between short prompts and the outbound translator can't prepend language labels ("Italiano:") to the final response.
- **MCP path is pinned** — as soon as a turn has been routed MCP, every later turn in the same session stays on MCP. The general path has no session memory (it returns a static article link), so dropping back to general mid-conversation would silently lose the prior messages. The pinning signal is the session messages file (`~/.betterproposals/sessions/<id>.json`) which only the MCP agent ever writes.

Metadata (pinned language, last path) is stored separately in `~/.betterproposals/sessions/<id>.meta.json`.

```bash
betterproposals ask "quali sono le mie impostazioni?" --session conv-7 --openrouter
betterproposals ask "sì, vorrei mettere le tasse al 21%" --session conv-7 --openrouter
# second turn stays in MCP with the conversation visible, language stays Italian
```

### Required setup

```bash
ollama pull ali6parmak/hy-mt1.5
ollama create hy-chat-translator-in  -f ./ModelFile_hy-mt15-in
ollama create hy-chat-translator-out -f ./ModelFile_hy-mt15-out
ollama pull nomic-embed-text
ollama pull qwen3.5:2b
ollama pull qwen3.5:4b
ollama pull qwen3.5:9b
```

### Options

| Option | Description | Default |
|--------|-------------|---------|
| `--endpoint <url>` | Ollama endpoint for translation + embeddings | `$BETTERPROPOSALS_LLAMA_URL` or `http://localhost:11434/api/chat` |
| `--openrouter` | Run the whole pipeline on OpenRouter — translation, embeddings, intent gate, reranker, agent | off |
| `--translator-in <name>` | IN translator model | `$BETTERPROPOSALS_TRANSLATOR_IN` or `hy-chat-translator-in` |
| `--translator-out <name>` | OUT translator model | `$BETTERPROPOSALS_TRANSLATOR_OUT` or `hy-chat-translator-out` |
| `--embed-model <name>` | Embedding model (triage + article matching) | `$BETTERPROPOSALS_EMBED_MODEL` or `nomic-embed-text` |
| `--reranker-model <name>` | Model for the top-K article reranker (OpenRouter only) | `$BETTERPROPOSALS_RERANKER_MODEL` or `deepseek/deepseek-v4-flash` on OpenRouter |
| `--no-reranker` | Disable the LLM reranker; fall back to top-1 cosine on the general path | off |
| `--mcp-tier <tier>` | Force `simple` / `medium` / `complex` | auto-detected |
| `--mcp-model <name>` | Pin a specific MCP model, overrides the tier mapping | — |
| `--mcp-timeout <seconds>` | Per-request timeout on the MCP path | inherits `ai` defaults |
| `--translate-timeout <seconds>` | Per-request timeout for translate calls | 120 |
| `--no-translate` | Treat input as English, skip both translate steps | off |
| `--force <general\|mcp>` | Bypass triage | — |
| `--triage-only` | Print the triage decision and exit | off |
| `--session <id>` | Persist MCP-path history under this ID | — |
| `--num-ctx <n>` | Ollama context window (MCP path only) | inherits `ai` defaults |
| `--max-iterations <n>` | Max tool-calling rounds on the MCP path | `8` |
| `--max-tool-items <n>` | Cap on tool-result `data` array items | inherits `ai` defaults |
| `--token <value>` | Use this Better Proposals API token directly (skips local keychain lookup; implies `--openrouter`). Intended for server-side / web-agent callers that hold their own token. | — |
| `--json` | Output structured `{language, decision, mcpTier, mcpModel, article, response, englishResponse, trace}` | off |

### Server-side use (`--token`)

The web-app `Ask AI` page and any third-party orchestrator that already holds a per-user Better Proposals token can call the CLI without running `betterproposals login` first:

```bash
betterproposals ask "create a proposal for Acme" \
    --openrouter \
    --session conv-101-42 \
    --token <64-char-cli-token> \
    --json
```

When `--token` is provided:
- Local keychain / credentials-file lookup is skipped entirely.
- If the token expires the CLI throws (`Token expired. The caller must re-issue a token.`); the web agent's PHP wrapper catches this, rotates the token in `CLI_User_Tokens`, and retries.
- The session file is still keyed by `--session`, so multiple users can share the same host without colliding.

### Debugging

`--triage-only` short-circuits the route and prints the decision:

```bash
betterproposals ask "How do I change my brand colors?" --triage-only
# path: general
# generalScore: 0.9123  (best anchor: How do I customize my brand logo and colors?)
# mcpScore:     0.4521  (best anchor: Show me my brand settings)
# language: en (English)
# englishPrompt: How do I change my brand colors?
```

## Commands

### `login`

Opens a browser window to authenticate with your Better Proposals account. The token is stored in the OS keychain and reused by subsequent commands.

```bash
betterproposals login
```

The CLI is available on the **Premium** and **Enterprise** plans. Free trials of those
plans are not included for now. On any other plan, login is refused with a message
pointing to
<https://betterproposals.io/2/upgrade/>. The same applies to an account that downgrades
after authenticating — access ends at the next token refresh rather than when the refresh
token expires.

---

### `logout`

Removes the stored credentials and logs the CLI out.

```bash
betterproposals logout
```

Clears the token from the OS keychain (and the `~/.config/betterproposals/credentials.json`
fallback, where no keychain is available), along with the cached account limits. The MCP server
reads the same credentials, so this signs out any registered AI agents too. They stay registered,
but every tool call fails until you run `betterproposals login` again.

---

### `update`

Check GitHub for a newer release and update the CLI binary (and the companion
`betterproposals-mcp` binary, if it's on your PATH) in place.

```bash
betterproposals update [options]
```

| Option | Description |
|--------|-------------|
| `--check` | Only report whether a newer version exists; don't install |
| `--force` | Reinstall the latest version even if you're already up to date |

Running from source (`bun src/stdio/index.js`) prints a notice instead — use `git pull` /
`bun install` to update a source checkout.

#### Update notifications

After any command, the CLI prints a one-line notice to **stderr** if a newer release exists, e.g.:

```
Update available: v1.0.0 → v1.0.1 — run `betterproposals update` to upgrade.
```

The check is non-blocking (refreshed in the background, at most once every 24h, cached at
`~/.betterproposals/update-check.json`) and only shows in an interactive terminal — it's
suppressed when output is piped/redirected, in CI, or on source runs, and never touches stdout
so `--json` output stays clean. Opt out entirely with `BETTERPROPOSALS_NO_UPDATE_CHECK=1`.

**Via MCP / AI agents.** A terminal nudge never reaches users who only drive the CLI through an
agent, so the same cached check is surfaced where agents actually read:

- **MCP server** — when a newer release is cached, the server advertises it in its `instructions`
  at connection time, so the agent can proactively tell the user to run `betterproposals update`.
- **`ai` / `ask` agents** — the note is appended to the agent's system prompt.
- **`cli_status` tool** — an on-demand tool (exposed over MCP and to the `ai`/`ask` agents) that
  does a *live* check and returns `{ current, latest, updateAvailable, updateCommand }`. Use it
  when asked "what version am I on?" or "is the CLI up to date?". This is the deterministic path;
  the instructions/system-prompt notes are best-effort nudges.

All of these are gated by the same `BETTERPROPOSALS_NO_UPDATE_CHECK=1` opt-out, except the
explicit `cli_status` tool, which always answers when called.

---

### `documents all`

List all documents.

```bash
betterproposals documents all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents new`

List new documents.

```bash
betterproposals documents new [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents opened`

List opened documents.

```bash
betterproposals documents opened [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents sent`

List sent documents.

```bash
betterproposals documents sent [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents signed`

List signed documents.

```bash
betterproposals documents signed [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents paid`

List paid documents.

```bash
betterproposals documents paid [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |
| `-t, --type <number>` | Filter by document type ID | — |

---

### `documents get <id>`

Get details for a single document.

```bash
betterproposals documents get <id>
```

---

### `documents count`

Get the total number of documents.

```bash
betterproposals documents count
```

---

### `documents create`

Create a new document.

```bash
betterproposals documents create --company <value> [options]
```

| Option | Description |
|--------|-------------|
| `-c, --company <value>` | **(Required)** Company ID or name. If a name is given and not found, a new company is created. |
| `--cover <id>` | Cover ID |
| `--template <id>` | Template ID to copy from |
| `--document-type <value>` | Document type ID or name |
| `--brand <id>` | Brand ID (uses default brand if omitted) |
| `--currency <code>` | Currency as 3-letter code, e.g. `USD` |
| `--tax <value>` | Enable tax |
| `--tax-label <label>` | Tax label |
| `--tax-amount <amount>` | Tax amount |
| `--contacts <json>` | Contacts as JSON array, e.g. `[{"FirstName":"Jane","Email":"jane@example.com"}]` |
| `--merge-tags <json>` | Merge tags as JSON array, e.g. `[{"tag":"my_tag","value":"My Value"}]` |
| `--nudge-campaign <id>` | [Nudge](#nudge) campaign of the document, started when it is sent; `0` for none. Omitted, the document gets the campaign of its template |

---

### `documents create-cover`

Create a document cover.

```bash
betterproposals documents create-cover [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `--brand-id <id>` | Brand ID | uses brand settings |
| `--cover-name <name>` | Cover name | `Untitled` |
| `--bg-colour <hex>` | Background colour | `111111` |
| `--headline <text>` | Headline text | `Proposal for _________` |
| `--subheader <text>` | Subheader text | `Written by ________ for ________` |
| `--text-colour <hex>` | Text colour | `ffffff` |
| `--text-align <align>` | Text alignment | `left` |
| `--button-style <style>` | Button style | `round` |
| `--button-text <text>` | Button text | `Start Reading Proposal` |

---

### `documents edit <id>`

Edit an existing document. Only the provided fields are changed.

```bash
betterproposals documents edit <id> [options]
```

| Option | Description |
|--------|-------------|
| `-c, --company <value>` | Company ID or name. If a name is given and not found, a new company is created. |
| `--cover <id>` | Cover ID |
| `--document-type <value>` | Document type ID or name |
| `--brand <id>` | Brand ID |
| `--currency <code>` | Currency as 3-letter code, e.g. `USD` |
| `--tax <value>` | Enable tax |
| `--tax-label <label>` | Tax label |
| `--tax-amount <amount>` | Tax amount |
| `--description <text>` | Document description |
| `--contacts <json>` | Contacts as JSON array, they replace the existing ones (contacts that already signed are never removed or modified), e.g. `[{"FirstName":"Jane","Email":"jane@example.com"}]` |
| `--merge-tags <json>` | Merge tags as JSON array, e.g. `[{"tag":"my_tag","value":"My Value"}]` |

---

### `documents edit-cover <id>`

Edit a document cover. Only the provided fields are changed.

```bash
betterproposals documents edit-cover <id> [options]
```

| Option | Description |
|--------|-------------|
| `--brand-id <id>` | Brand ID |
| `--cover-name <name>` | Cover name |
| `--bg-colour <hex>` | Background colour |
| `--headline <text>` | Headline text |
| `--subheader <text>` | Subheader text |
| `--text-colour <hex>` | Text colour |
| `--text-align <align>` | Text alignment |
| `--button-style <style>` | Button style |
| `--button-text <text>` | Button text |

---

### `documents pricing <id>`

Add the pricing block to a document or, when the document already has one (e.g. created from a template), edit it. Tables and items without an `ID` are created, with an `ID` they are updated, or deleted with `"Delete": true`. Quote totals are recalculated. When the tables or line items are more than the API accepts in a single request, they are sent automatically with more requests. Returns the resulting pricing tables with their IDs.

```bash
betterproposals documents pricing <id> [options]
```

| Option | Description |
|--------|-------------|
| `--section <value>` | Used only when the block is added: existing section ID or name of a new section. Omit for a new untitled section |
| `--position <number>` | Used only when the block is added: position of the block in the section, starting from 1. Omit to append it at the end |
| `--title <text>` | Title of the pricing block |
| `--tables <json>` | Pricing tables as JSON array, e.g. `[{"Title":"Services","Items":[{"Label":"Website design","UnitCost":1000,"Quantity":1,"RecurringType":"one-off"}]}]`. Edit: `[{"ID":444,"Items":[{"ID":555,"UnitCost":1200},{"ID":556,"Delete":true}]}]` |

---

### `documents links <id>`

Generate the personal link of every recipient of a document **without sending any email**, so you can deliver the links yourself. Recipients are saved as document contacts; recipients that already signed cannot be removed or modified. Counts as a send towards the monthly sending limit of the plan and follows the same rules as the send page.

```bash
betterproposals documents links <id> [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `--recipients <json>` | Recipients as JSON array (max 25), e.g. `[{"FirstName":"Jane","Email":"jane@example.com","RequiredToSign":true}]` | the existing contacts |
| `--sign-order <true\|false>` | Recipients must sign in the order they appear | the sign order saved on the document |
| `--password <password>` | Password protection for the document, empty to remove it | the password saved on the document |

---

### `documents library-block <id>`

Add a block of your Content Library (content block, text, video or full width image) to a document, exactly like the editor does: the block keeps the content and settings saved in the library. Find the blocks with [`library all`](#library-all).

```bash
betterproposals documents library-block <id> --library-id <id> --library-type <type> [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `--library-id <id>` | ID of the Content Library block (required) | |
| `--library-type <type>` | Type of the Content Library block: `customblock`, `text`, `video` or `bigphoto` (required) | |
| `--section <value>` | Existing section ID or name of a new section | a new untitled section |
| `--position <number>` | Position of the block in the section, starting from 1 | at the end of the section |

---

### `documents library-section <id>`

Add a section of your Content Library to a document, exactly like the editor does: a new section after the existing ones, with the name and all the blocks of the library section.

```bash
betterproposals documents library-section <id> --library-id <id>
```

| Option | Description |
|--------|-------------|
| `--library-id <id>` | ID of the Content Library section (required) |

---

### `documents library-pricing <id>`

Add a pricing table of your Content Library, with all its line items, to the pricing block of a document, exactly like the editor does. When the document has no pricing block yet, the block is added with the table in it. Quote totals are recalculated. The table can then be changed with [`documents pricing`](#documents-pricing-id) using the returned table ID.

```bash
betterproposals documents library-pricing <id> --library-id <id> [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `--library-id <id>` | ID of the Content Library pricing table (required) | |
| `--table-position <number>` | Position of the table among the tables of the pricing block, starting from 1 | after the last table |
| `--section <value>` | Used only when the pricing block is added: existing section ID or name of a new section | a new untitled section |
| `--position <number>` | Used only when the pricing block is added: position of the block in the section, starting from 1 | at the end of the section |

---

### `documents nudge <id>`

Get the [Nudge](#nudge) campaign of a document and its runs: one per contact and stage, with every follow-up email, its due date and its status, and when the contact last opened the document.

```bash
betterproposals documents nudge <id>
```

---

### `documents nudge-assign <id> <campaignId>`

Assign a [Nudge](#nudge) campaign to a document, replacing the one it has. On a document already sent, the runs of the old campaign end and the new campaign starts for every contact: at stage 2 when the document was opened, at stage 1 otherwise. On a document not sent yet, the campaign starts when it is sent.

```bash
betterproposals documents nudge-assign <id> <campaignId>
```

---

### `documents nudge-unassign <id>`

Remove the Nudge campaign from a document. Its runs end, so no more follow-up emails come up for it.

```bash
betterproposals documents nudge-unassign <id>
```

---

### `settings get`

Get account settings.

```bash
betterproposals settings get
```

---

### `settings brands`

Get brand settings.

```bash
betterproposals settings brands
```

---

### `settings merge-tags`

Get custom merge tags.

```bash
betterproposals settings merge-tags [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |

---

### `currencies all`

List all currencies.

```bash
betterproposals currencies all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |

---

### `currencies get <id>`

Get details for a single currency.

```bash
betterproposals currencies get <id>
```

---

### `companies all`

List all companies.

```bash
betterproposals companies all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |

---

### `companies get <id>`

Get details for a single company.

```bash
betterproposals companies get <id>
```

---

### `companies create`

Create a new company.

```bash
betterproposals companies create --company-name <name>
```

| Option | Description |
|--------|-------------|
| `-n, --company-name <name>` | **(Required)** Company name |

---

### `document-types all`

List all document types.

```bash
betterproposals document-types all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |

---

### `document-types create`

Create a new document type.

```bash
betterproposals document-types create --type-name <name> [options]
```

| Option | Description |
|--------|-------------|
| `--type-name <name>` | **(Required)** Document type name |
| `--type-colour <hex>` | Colour hex code (default: `#01A3EF`) |

---

### `templates get <id>`

Get details for a single template.

```bash
betterproposals templates get <id>
```

---

### `templates all`

List all templates.

```bash
betterproposals templates all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page | `10` |

---

### `templates nudge-assign <id> <campaignId>`

Assign a [Nudge](#nudge) campaign to a template: documents created from it get the campaign. Documents already created keep theirs.

```bash
betterproposals templates nudge-assign <id> <campaignId>
```

---

### `templates nudge-unassign <id>`

Remove the Nudge campaign from a template. Documents already created from it keep theirs.

```bash
betterproposals templates nudge-unassign <id>
```

---

### `library all`

List the items of your Content Library, newest first: blocks (`customblock` content block, `text`, `video`, `bigphoto` full width image), sections (`section`) and pricing tables (`pricing_table`), with a short preview of their content.

```bash
betterproposals library all [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --page <number>` | Page number | `1` |
| `-n, --per-page <number>` | Results per page (max 100) | `10` |
| `--type <type>` | Only items of this type: `customblock`, `text`, `video`, `bigphoto`, `section` or `pricing_table` | all the types |
| `--search <text>` | Only items whose name contains this text | |
| `--folder <id>` | Only items in this Content Library folder | |
| `--prebuilt` | List the prebuilt blocks and sections of Better Proposals (the Prebuilt panels of the editor) instead of your Content Library. They are added to documents with the same commands | |

---

### `library get <type> <id>`

Get a Content Library item (also a prebuilt block or section) with its full content: the HTML and settings of a block, the blocks of a section, the line items of a pricing table.

```bash
betterproposals library get <type> <id>
```

---

### Nudge

Nudge runs follow-up campaigns on sent documents. A campaign has two stages: **stage 1** for contacts who haven't opened the document, **stage 2** for contacts who opened it but haven't signed. Sending a document with a campaign starts a run of the stage for each contact, and each email of the run becomes a to-do, due a delay after the stage starts. **Nudge never sends emails:** you send each one from your own email account (`nudge actions get` gives it ready to send, with the merge tags filled in and the contact's personal link) and then mark it as sent.

Every `nudge` command needs a Nudge seat; creating or changing campaigns also needs the Nudge permission. Check both with `nudge status`. Results follow your access level, so team and own-documents users only see their documents.

| Command | Description |
|---------|-------------|
| `nudge status` | Whether the account has Nudge, your seat and permission, the seats used and how often you get the digest email |
| `nudge merge-tags` | The merge tags of Nudge emails; `{{link_to_document}}` adds the contact's personal link |
| `nudge premade` | The premade email sequences and the stage each one is written for |
| `nudge preferences <interval>` | How often you get the Nudge digest email: `daily`, `weekly` or `never` |
| `nudge stats [--campaign <id>] [--user <id>] [--from <date>] [--to <date>]` | Counts for the account and per campaign over the runs started in the period: runs, emails sent, skipped and waiting, opens within 48 hours of an email, won and lost documents, average days to sign |

**Campaigns and emails**

| Command | Description |
|---------|-------------|
| `nudge campaigns all [-p <n>] [-n <n>] [--name <text>]` | List the campaigns, newest first |
| `nudge campaigns get <id>` | A campaign with the emails of both stages and the templates it is assigned to |
| `nudge campaigns create --name <name> [--stages <json>] [--premade-stage-1 <id>] [--premade-stage-2 <id>]` | Create a campaign with your own emails, e.g. `--stages '[{"Stage":1,"Emails":[{"Subject":"Hi {{first_name}}","Content":"...","Delay":2,"DelayUnit":"days"}]}]'`, or with premade sequences |
| `nudge campaigns edit <id> --name <name>` | Rename a campaign |
| `nudge campaigns duplicate <id>` | Copy a campaign with its emails |
| `nudge campaigns delete <id> [--unassign]` | Delete a campaign; runs in progress keep going. `--unassign` also removes it from its documents and templates |
| `nudge campaigns add-premade <id> --stage <1\|2> --premade <id>` | Fill an empty stage with a premade sequence written for it |
| `nudge campaigns assign-documents <id> <documentIds...>` | Assign a campaign to up to 100 documents at once |
| `nudge emails create <campaignId> --stage <1\|2> --content <text> [--subject <text>] [--name <name>] [--delay <n>] [--delay-unit <unit>]` | Add an email to a stage; runs of that stage in progress get it too |
| `nudge emails edit <id> [--name] [--subject] [--content] [--delay] [--delay-unit]` | Change an email; a new delay moves the due date of the emails still waiting |
| `nudge emails delete <id>` | Delete an email and its emails still waiting in runs in progress |

Email content is plain text of up to 1850 characters, as it is opened from a mailto link. Delays go from 1 to 99 `hours`, `days`, `weeks` or `months` (a month is 30 days).

**To-do list**

| Command | Description |
|---------|-------------|
| `nudge actions all [--tab <tab>] [--user <id>] [--team <id\|none>] [--document-type <id>] [--campaign <id>] [--document <id>]` | The to-dos, like the tabs of the app: `today` (default, overdue included), `overdue`, `upcoming` or `past` |
| `nudge actions get <id>` | A to-do as an email ready to send: recipient, subject and content with the merge tags filled in, the personal link |
| `nudge actions sent <id>` | Mark an email as sent, after you sent it |
| `nudge actions skip <id>` | Skip an email |
| `nudge actions edit <id> [--title] [--subject] [--content] [--delay] [--delay-unit] [--update-original]` | Change an email for this contact only; `--update-original` saves the subject and content to the campaign email instead |
| `nudge runs stop <id>` | Stop the follow-up of a contact and stage |
| `nudge runs resume <id>` | Resume it; emails now past due are skipped |

Campaigns are assigned with [`documents nudge-assign`](#documents-nudge-assign-id-campaignid), [`templates nudge-assign`](#templates-nudge-assign-id-campaignid) and `documents create --nudge-campaign`.

---

### `ai <prompt>`

Send a natural-language prompt to a Llama (Ollama-compatible) endpoint with access to all Better Proposals tools. Drives the full agent loop locally — tool defs are advertised to the model, returned `tool_calls` are dispatched against the same handlers the MCP server uses, and results are fed back until the model produces a final answer.

```bash
betterproposals ai "<prompt>" [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `--endpoint <url>` | Ollama-compatible chat endpoint | `$BETTERPROPOSALS_LLAMA_URL` or `http://localhost:11434/api/chat` |
| `--openrouter` | Run on OpenRouter instead of local Ollama (needs `OPENROUTER_API_KEY`) | off |
| `--model <name>` | Model name | `$BETTERPROPOSALS_LLAMA_MODEL` or `qwen3.5:2b` (Ollama) / `qwen/qwen3.5-9b` (OpenRouter) |
| `--system <text>` | Override the default system prompt | built-in (includes today's local date) |
| `--max-iterations <n>` | Maximum tool-calling rounds before giving up | `8` |
| `--timeout <seconds>` | Per-request timeout in seconds | `$BETTERPROPOSALS_LLAMA_TIMEOUT` or `300` |
| `--num-ctx <n>` | Ollama context window in tokens (Ollama only) | `$BETTERPROPOSALS_LLAMA_NUM_CTX` or `16384` |
| `--max-tool-items <n>` | Max items kept from a tool result `data` array | `$BETTERPROPOSALS_LLAMA_MAX_TOOL_ITEMS` or `25` |
| `--session <id>` | Persist conversation history under this ID so multi-turn chat works across invocations | `$BETTERPROPOSALS_LLAMA_SESSION` (none) |
| `--json` | Output a structured JSON object with the tool-call trace | off |