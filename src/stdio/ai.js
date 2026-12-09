import { z } from 'zod';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join, dirname } from 'path';
import { TOOLS, TOOLS_BY_NAME } from './tools.js';
import { resolveProvider, resolveApiKey, chatWithTools, formatToolResultMessage } from './provider.js';
import { getUpdateInfo, maybeRefreshUpdateCache } from './update.js';
import { describeLimit } from '../core/limits.js';
import { getCachedLimits } from './limits-cache.js';

// Agent loop that lets a locally-hosted Llama (or any Ollama-compatible
// endpoint) drive the Better Proposals tools exposed by `src/tools.js`.
// The web-app's simulated shell shells out to `betterproposals ai "<prompt>"`
// and reads the structured JSON response when --json is set.

const DEFAULT_ENDPOINT = 'http://localhost:11434/api/chat';
const DEFAULT_MODEL = 'qwen3.5:2b';
// Default model when running against OpenRouter instead of local Ollama.
const DEFAULT_OPENROUTER_MODEL = 'qwen/qwen3.5-9b';
const DEFAULT_MAX_ITERATIONS = 8;
// Per-request timeout. Generous default because large local models on CPU
// can take minutes for a single response; overrideable via --timeout or env.
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
// Ollama defaults num_ctx to 2048, which silently truncates large tool
// results from the front. Set explicitly so the model actually sees what
// it's reasoning over.
const DEFAULT_NUM_CTX = 16384;
// Cap on how many array items we feed back from a tool result. Big
// paginated responses overwhelm small/local models even with a big
// context window. Results are sorted newest-first by the API, so keeping
// the first N preserves the most relevant data for date/recency queries.
const DEFAULT_MAX_TOOL_RESULT_ITEMS = 25;
// Cap on total persisted session messages (system prompt excluded). Older
// turns get dropped first when over the limit. Prevents the context from
// growing unbounded across many turns of a long conversation.
const DEFAULT_MAX_SESSION_MESSAGES = 40;

function buildDefaultSystem() {
    // Use the user's local date, not UTC — when the machine's TZ is ahead
    // of UTC (e.g. CET/CEST) right after midnight, toISOString() still
    // reports yesterday and the model ends up answering for the wrong day.
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const base = `You are the Better Proposals assistant. You help the user manage their proposals, companies, templates, Nudge follow-ups, and account settings by calling the provided tools.

Today's date is ${today}. Use this whenever the user asks about "today", "yesterday", or relative dates.

Rules:
- When the user asks about their Better Proposals data, call the appropriate tool. Never invent IDs, names, dates, or counts.
- Pass arguments as a JSON object matching the tool's parameter schema.
- Messages with role "tool" contain JSON data returned by a tool YOU just called. They are NOT new input from the user — they are the answer to your tool call. Read the JSON, extract the information the user asked for, and respond in natural language.
- Never tell the user "you've shared a JSON response" or ask them to clarify what to do with the tool data. They already asked their question; just answer it directly using the data.
- For date-based counting questions (e.g. "how many sent today/yesterday/this week"), the API returns items sorted newest-first. Page 1 ALWAYS contains the most recent items. Do NOT call the same paginated list tool again with page=2, page=3, etc. just to "check more" — if today's date isn't in page 1, it isn't in the dataset.
- Pagination guidance applies ONLY to paginated list tools (documents_list_*, companies_list, templates_list, currencies_list, document_types_list, settings_merge_tags, library_list, nudge_campaigns_list). For write/get tools (documents_create, documents_get, companies_create, etc.) call them whenever they are needed — this restriction does not apply.
- nudge_actions_list in the today, overdue and upcoming tabs is NOT newest-first: the to-dos come in due date order, earliest first. When such a page comes back full (as many rows as per_page), request the next page, until a page is not full, so no follow-up is missed. The past tab is latest first, like the other lists.
- When you have enough information, reply with a direct natural-language answer and stop calling tools.
- ${describeLimit(getCachedLimits())} If content won't fit, shorten it or split it across parameters rather than sending it and hoping.`;

    const update = getUpdateInfo();
    return update
        ? base + `\n\nA newer Better Proposals CLI is available (${update.current} → ${update.latest}). ` +
            'If appropriate, let the user know they can update by running `betterproposals update`.'
        : base;
}

// Minimal zod → JSON-Schema converter covering the types used in src/core/tools.js
// (string, number, boolean, enum, literal, union, array, optional, default).
// The arguments are validated with the zod schema itself, so the model has to
// be told the real types: a stage of 1 or 2 described as a string comes back
// as "1" and is refused. An unknown type is described as a string rather than
// crashing. We intentionally avoid pulling in `zod-to-json-schema` to keep the
// dep tree small.
function zodTypeToJsonSchema(type) {
    const def = type._def;
    const out = {};

    switch (def.typeName) {
        case 'ZodString':
            out.type = 'string';
            for (const check of def.checks ?? []) {
                if (check.kind === 'length') {
                    out.minLength = check.value;
                    out.maxLength = check.value;
                }
                if (check.kind === 'min') out.minLength = check.value;
                if (check.kind === 'max') out.maxLength = check.value;
                if (check.kind === 'regex') out.pattern = check.regex.source;
            }
            break;
        case 'ZodNumber':
            out.type = 'number';
            for (const check of def.checks ?? []) {
                if (check.kind === 'int') out.type = 'integer';
                if (check.kind === 'min') out[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = check.value;
                if (check.kind === 'max') out[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = check.value;
            }
            break;
        case 'ZodBoolean':
            out.type = 'boolean';
            break;
        case 'ZodEnum':
            out.type = 'string';
            out.enum = [...def.values];
            break;
        case 'ZodLiteral':
            out.type = Number.isInteger(def.value) ? 'integer' : typeof def.value;
            out.enum = [def.value];
            break;
        case 'ZodUnion': {
            const options = def.options.map(zodTypeToJsonSchema);
            // Literals of one type, like a stage of 1 or 2, read best as one enum
            if (options.every((option) => option.enum && option.type === options[0].type)) {
                out.type = options[0].type;
                out.enum = options.flatMap((option) => option.enum);
            } else {
                out.anyOf = options;
            }
            break;
        }
        case 'ZodArray':
            out.type = 'array';
            out.items = zodTypeToJsonSchema(def.type);
            if (def.minLength) out.minItems = def.minLength.value;
            if (def.maxLength) out.maxItems = def.maxLength.value;
            break;
        default:
            out.type = 'string';
    }

    return out;
}

function zodFieldToJsonSchema(field) {
    let inner = field;
    let optional = false;
    let hasDefault = false;
    let defaultValue;

    while (true) {
        const typeName = inner?._def?.typeName;
        if (typeName === 'ZodDefault') {
            hasDefault = true;
            defaultValue = inner._def.defaultValue();
            inner = inner._def.innerType;
        } else if (typeName === 'ZodOptional') {
            optional = true;
            inner = inner._def.innerType;
        } else {
            break;
        }
    }

    const schema = zodTypeToJsonSchema(inner);
    const description = field.description ?? inner.description;
    if (description) schema.description = description;
    if (hasDefault) schema.default = defaultValue;

    return { schema, required: !optional && !hasDefault };
}

function zodShapeToJsonSchema(shape) {
    const properties = {};
    const required = [];
    for (const [key, field] of Object.entries(shape)) {
        const { schema, required: isRequired } = zodFieldToJsonSchema(field);
        properties[key] = schema;
        if (isRequired) required.push(key);
    }
    const out = { type: 'object', properties };
    if (required.length > 0) out.required = required;
    return out;
}

export function toolToOllamaSpec(tool) {
    return {
        type: 'function',
        function: {
            name: tool.name,
            description: tool.description,
            parameters: zodShapeToJsonSchema(tool.inputSchema),
        },
    };
}

// Per-tool field projections. The raw API responses include large nested
// blobs (PriceTables, Contacts, long Descriptions, full Preview URLs) that
// overwhelm small/local models and drown out the original question. We
// project each item down to the fields actually useful for answering
// typical questions; the full raw JSON is still written to disk for
// debugging or downstream consumers.
const DOCUMENT_FIELDS = ['ID', 'CompanyName', 'OriginalDateSent', 'DateCreated', 'SubjectLine', 'TypeID', 'CurrencyCode', 'OneOffTotal', 'MonthlyTotal', 'QuarterlyTotal', 'AnnualTotal'];

const TOOL_PROJECTIONS = {
    documents_list:        DOCUMENT_FIELDS,
    documents_list_new:    DOCUMENT_FIELDS,
    documents_list_opened: DOCUMENT_FIELDS,
    documents_list_sent:   DOCUMENT_FIELDS,
    documents_list_signed: DOCUMENT_FIELDS,
    documents_list_paid:   DOCUMENT_FIELDS,
    // Keep the editor link, so the agent can give it to the user
    documents_get:         [...DOCUMENT_FIELDS, 'Editor'],

    templates_list:        ['ID', 'TemplateName', 'TypeID', 'DateCreated', 'DateEdited', 'QuoteAmount', 'MonthlyAmount', 'QuarterlyAmount', 'AnnualAmount', 'Default'],
    companies_list:        ['ID', 'CompanyName', 'DateCreated', 'DateEdited'],
    currencies_list:       ['ID', 'CurrencyName', 'CurrencySymbol', 'CurrencyCode'],
    // Drop TypeIcon — it's an HTML <i> tag that the model often mistakes
    // for instruction markup.
    document_types_list:   ['ID', 'TypeName', 'TypeNameSingular', 'TypeColour', 'NumberOfOutstandingDocuments', 'NumberOfTemplates'],
    settings_merge_tags:   ['ID', 'Name', 'Tag', 'Fallback', 'Archived'],
    library_list:          ['ID', 'Type', 'Name', 'Prebuilt', 'Category', 'FolderName', 'Preview', 'DateEdited'],
    nudge_campaigns_list:  ['ID', 'Name', 'Emails', 'DocumentsAssigned', 'TemplatesAssigned', 'ActiveRuns', 'DateCreated'],
    nudge_actions_list:    ['ID', 'RunID', 'Title', 'DueDate', 'DateActioned', 'Status', 'StatusText', 'IsTodo', 'IsOverdue', 'IsCurrentStep', 'Stage', 'Campaign', 'Document', 'Recipient', 'RecentlyOpened'],
    // Singletons — `data` is an object, not an array. Same projection
    // mechanism still applies via the `else if` branch in reduceToolResult.
    settings_get:          ['CurrencyID', 'Tax', 'TaxLabel', 'TaxAmount', 'TimeZone', 'DateEdited', 'CustomerJourneysActive', 'CustomerJourneysDefault'],
    settings_brand:        ['ID', 'Name', 'CompanyName', 'Default', 'PageTitle', 'CurrencyID', 'Tax', 'TaxLabel', 'TaxAmount', 'ShowBadge', 'DateCreated', 'DateEdited'],
};

// Where persisted conversation histories live, one JSON file per
// --session <id>. The web-app's simulated shell passes the same id for
// each prompt from a given user/conversation so the model retains context
// across CLI invocations (each `betterproposals ai` call is a separate
// process and would otherwise start fresh).
const SESSIONS_DIR = join(homedir(), '.betterproposals', 'sessions');

export function sessionPath(id) {
    // Sanitize: only allow word chars, dashes, dots — sessions IDs come from
    // callers, so don't let them path-traverse.
    const safe = String(id).replace(/[^A-Za-z0-9._-]/g, '_');
    return join(SESSIONS_DIR, `${safe}.json`);
}

// Side-channel metadata (language, pinned path) lives alongside the
// messages file as `<id>.meta.json`. Keeping them separate avoids mutating
// the messages structure and keeps the message file backward-compatible.
export function sessionMetaPath(id) {
    const safe = String(id).replace(/[^A-Za-z0-9._-]/g, '_');
    return join(SESSIONS_DIR, `${safe}.meta.json`);
}

// Has this session previously routed through the MCP path? The messages
// file is only ever written by runAgent (MCP path), so its existence is
// the signal. The general path never writes it.
export function sessionHasBeenMcp(id) {
    if (!id) return false;
    return existsSync(sessionPath(id));
}

export function loadSessionMeta(id) {
    if (!id) return null;
    const path = sessionMetaPath(id);
    if (!existsSync(path)) return null;
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

export function saveSessionMeta(id, patch) {
    if (!id || !patch) return;
    const existing = loadSessionMeta(id) ?? {};
    const merged = { ...existing, ...patch };
    mkdirSync(dirname(sessionMetaPath(id)), { recursive: true });
    writeFileSync(sessionMetaPath(id), JSON.stringify(merged), 'utf8');
}

function loadSession(id) {
    if (!id) return [];
    const path = sessionPath(id);
    if (!existsSync(path)) return [];
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// Build a short plain-text digest of the most recent turns in a session,
// for feeding conversation context to the routing intent gate. Tool
// messages are summarized (not dumped) to keep it compact. Returns '' when
// there's no session or no history.
export function loadSessionContext(id, { maxTurns = 4, maxChars = 1200 } = {}) {
    const msgs = loadSession(id).filter((m) => m.role === 'user' || m.role === 'assistant');
    const recent = msgs.slice(-maxTurns);
    const lines = recent.map((m) => {
        const who = m.role === 'user' ? 'User' : 'Assistant';
        const text = (typeof m.content === 'string' ? m.content : '').replace(/\s+/g, ' ').trim();
        return text ? `${who}: ${text}` : null;
    }).filter(Boolean);
    let out = lines.join('\n');
    if (out.length > maxChars) out = out.slice(out.length - maxChars);
    return out;
}

function saveSession(id, messages, maxMessages) {
    if (!id) return;
    // System message is regenerated each run (today's date is dynamic), so
    // never persist it. Drop the oldest turns first if over the cap.
    const persisted = messages.filter((m) => m.role !== 'system');
    const trimmed = persisted.length > maxMessages
        ? persisted.slice(persisted.length - maxMessages)
        : persisted;
    const path = sessionPath(id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(trimmed), 'utf8');
}

// Where we drop full raw tool responses for this process. Useful for
// debugging and for the web app's "show me what the model actually saw"
// affordance, without putting megabytes of JSON into the LLM context.
const RAW_DIR = join(tmpdir(), 'betterproposals-ai', `${process.pid}-${Date.now()}`);
let rawDirReady = false;
let rawCallIndex = 0;

function saveRawToolResponse(toolName, content) {
    if (!rawDirReady) {
        mkdirSync(RAW_DIR, { recursive: true });
        rawDirReady = true;
    }
    const path = join(RAW_DIR, `${String(rawCallIndex++).padStart(3, '0')}-${toolName}.json`);
    writeFileSync(path, content, 'utf8');
    return path;
}

function projectItem(item, fields) {
    const out = {};
    for (const k of fields) {
        if (k in item) out[k] = item[k];
    }
    return out;
}

// Whether a list is not newest-first: the Nudge to-dos waiting to be sent come
// in due date order, so the items on the next pages are not older ones that
// can be ignored. The past tab is latest first.
// per_page of the list tools is at most 50 (perPageSchema in src/core/tools.js)
const MAX_PER_PAGE = 50;
// Pages of to-dos the agent reads before answering with what it has, well
// within DEFAULT_MAX_ITERATIONS
const MAX_TODO_PAGES = 4;
const isDueDateOrdered = (toolName, args) => toolName === 'nudge_actions_list' && String(args?.tab ?? 'today').trim().toLowerCase() !== 'past';

// What to tell the model about the to-dos it did not get: small models skip
// the rule of the system prompt, so the result itself asks for the next page.
function dueDateOrderNote(total, maxItems, args) {
    const page = Number(args?.page) || 1;
    const perPage = Number(args?.per_page) || 10;
    // With no rows shown at all there is nothing to page towards
    if (maxItems < 1 || (total < perPage && total <= maxItems)) return '';

    // Go on in the largest pages that are not cut, from the page holding the
    // first row not shown: nothing is skipped, and at most size - 1 rows come
    // again, so the agent does not run out of rounds
    const shown = Math.min(total, maxItems);
    const seen = (page - 1) * perPage + shown;
    const size = Math.min(MAX_PER_PAGE, maxItems);
    const next = `per_page=${size} and page=${Math.floor(seen / size) + 1}`;

    const shownText = total > maxItems ? `Only the first ${shown} of these ${total} items are shown` : `This page is full (${perPage} items)`;
    return `${shownText}, and the list is in due date order, not newest-first, so there may be more: ` +
        `call the tool again with ${next} and the same filters before answering, so no follow-up is missed. ` +
        'Read every page before marking, skipping or editing any to-do, as those change the pages. ' +
        `Read at most ${MAX_TODO_PAGES} pages in all: if the list still goes on, answer with what you have and say that there are more.`;
}

// Reduce a raw tool response to what the model actually needs: project to
// key fields and cap the size of any `data` array. Always preserves
// `{status, data, _note, _total}` shape so existing JSON parsers work.
export function reduceToolResult(toolName, content, savedPath, maxItems, args) {
    const fields = TOOL_PROJECTIONS[toolName];
    try {
        const obj = JSON.parse(content);

        if (Array.isArray(obj?.data)) {
            const total = obj.data.length;
            const sliced = obj.data.slice(0, maxItems);
            obj.data = fields ? sliced.map((it) => projectItem(it, fields)) : sliced;
            if (isDueDateOrdered(toolName, args)) {
                const more = dueDateOrderNote(total, maxItems, args);
                obj._note = `${more ? more + ' ' : ''}${fields ? 'Projected to key fields only. ' : ''}Full raw JSON at ${savedPath}.`;
            } else {
                obj._note = total > maxItems
                    ? `Showing the ${maxItems} newest of ${total} items${fields ? ', projected to key fields only' : ''}. Items not shown are STRICTLY OLDER (sorted newest-first). For recency questions like "today", "this week", etc., do NOT request page=2+ — those items are guaranteed to be older. Full raw JSON at ${savedPath}.`
                    : `${fields ? 'Projected to key fields only. ' : ''}Full raw JSON at ${savedPath}.`;
            }
            if (total > maxItems) obj._total = total;
            return JSON.stringify(obj);
        }

        if (fields && obj && typeof obj.data === 'object' && obj.data !== null) {
            obj.data = projectItem(obj.data, fields);
            obj._note = `Projected to key fields only. Full raw JSON at ${savedPath}.`;
            return JSON.stringify(obj);
        }

        return content;
    } catch {
        return content;
    }
}

// Small models often quote what they send: "351" for an ID, "[1, 2]" for a
// list, "true" or "1" for a flag; or leave the quotes off a text, like 42 for
// a company name. Such a value is turned into the type the tool asks for
// before zod checks it; anything else is left for zod to refuse.
function coerceArg(value, schema) {
    const options = schema.anyOf ?? [schema];
    const types = options.map((option) => option.type);
    const fitsString = (text) => options.some((option) => option.type === 'string' && (!option.enum || option.enum.includes(text)));
    // An enum word in another case, like "None" for "none"
    const enumWord = (text) => options.flatMap((option) => (option.type === 'string' && option.enum) || [])
        .find((word) => typeof word === 'string' && word.toLowerCase() === text.trim().toLowerCase());

    if (typeof value === 'number' && types.includes('boolean') && (value === 1 || value === 0)) return value === 1;
    if (typeof value === 'number' && Number.isFinite(value) && !types.includes('integer') && !types.includes('number')
        && fitsString(String(value))) {
        return String(value);
    }
    // A JSON parameter (its description says JSON) sent as the list or object itself
    if (value !== null && typeof value === 'object' && types.includes('string') && !types.includes('array')
        && /\bJSON\b/.test(schema.description ?? '')) {
        return JSON.stringify(value);
    }
    // The items of a list, like IDs sent as ["2849", "2852"]
    if (Array.isArray(value) && schema.items) return value.map((item) => coerceArg(item, schema.items));
    if (typeof value !== 'string') return value;

    if (fitsString(value)) return value;
    if (enumWord(value) !== undefined) return enumWord(value);

    // Plain decimal numbers only, so "0x1A" or "1e3" never become another ID
    const text = value.trim();
    if (types.includes('integer') && /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))) return Number(text);
    if (types.includes('number') && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
    if (types.includes('boolean') && ['true', '1', 'false', '0'].includes(text)) return text === 'true' || text === '1';
    if (types.includes('array') && text.startsWith('[')) {
        try { return coerceArg(JSON.parse(text), schema); } catch { return value; }
    }

    return value;
}

export function coerceArgs(tool, args) {
    const properties = toolToOllamaSpec(tool).function.parameters.properties;
    // A null is an argument left out: zod's optional() takes undefined, not null
    return Object.fromEntries(Object.entries(args)
        .filter(([, value]) => value !== null)
        .map(([key, value]) => [key, properties[key] ? coerceArg(value, properties[key]) : value]));
}

// The arguments of a tool call as an object, or null when they are not a JSON
// object (a string or a list is refused, not taken apart into keys).
function parseArgs(args) {
    let parsed = args ?? {};
    if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed || '{}') ?? {}; } catch { return null; }
    }
    return typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

// Takes a normalized tool call { id, name, args } as produced by the
// provider layer. `args` may be an object (Ollama) or a JSON string
// (OpenRouter / Llama 3.2) — both are accepted.
async function invokeTool(call) {
    const name = call.name;
    const tool = TOOLS_BY_NAME[name];
    if (!tool) return { ok: false, content: JSON.stringify({ error: `Unknown tool: ${name}` }) };

    const args = parseArgs(call.args);
    if (args === null) return { ok: false, content: JSON.stringify({ error: `Could not parse arguments for ${name}` }) };

    try {
        const validated = z.object(tool.inputSchema).parse(coerceArgs(tool, args));
        const result = await tool.handler(validated);
        return { ok: true, content: JSON.stringify(result) };
    } catch (e) {
        return { ok: false, content: JSON.stringify({ error: e.message }) };
    }
}

export async function runAgent({
    prompt,
    provider = resolveProvider(),
    apiKey,
    endpoint = process.env.BETTERPROPOSALS_LLAMA_URL || DEFAULT_ENDPOINT,
    model,
    system = buildDefaultSystem(),
    maxIterations = DEFAULT_MAX_ITERATIONS,
    timeoutMs = Number(process.env.BETTERPROPOSALS_LLAMA_TIMEOUT) * 1000 || DEFAULT_REQUEST_TIMEOUT_MS,
    numCtx = Number(process.env.BETTERPROPOSALS_LLAMA_NUM_CTX) || DEFAULT_NUM_CTX,
    maxToolResultItems = Number(process.env.BETTERPROPOSALS_LLAMA_MAX_TOOL_ITEMS) || DEFAULT_MAX_TOOL_RESULT_ITEMS,
    sessionId = process.env.BETTERPROPOSALS_LLAMA_SESSION || null,
    maxSessionMessages = Number(process.env.BETTERPROPOSALS_LLAMA_MAX_SESSION_MESSAGES) || DEFAULT_MAX_SESSION_MESSAGES,
    onEvent,
} = {}) {
    if (!prompt || typeof prompt !== 'string') {
        throw new Error('runAgent: `prompt` is required.');
    }

    // Warm the version-check cache in the background so the update note in the
    // system prompt (see buildDefaultSystem) is current on the next invocation.
    maybeRefreshUpdateCache();

    // Provider-aware defaults: explicit model wins, else the env override
    // (Ollama only), else the per-provider default.
    if (!model) {
        model = provider === 'openrouter'
            ? DEFAULT_OPENROUTER_MODEL
            : (process.env.BETTERPROPOSALS_LLAMA_MODEL || DEFAULT_MODEL);
    }
    const resolvedKey = apiKey ?? resolveApiKey(provider);

    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    // Rehydrate prior turns from disk so the conversation feels continuous
    // across CLI invocations.
    messages.push(...loadSession(sessionId));
    messages.push({ role: 'user', content: prompt });

    const tools = TOOLS.map(toolToOllamaSpec);
    const trace = [];

    for (let i = 0; i < maxIterations; i++) {
        const { assistantMessage, toolCalls } = await chatWithTools({
            provider, endpoint, apiKey: resolvedKey, model, messages, tools, numCtx, timeoutMs,
        });
        messages.push(assistantMessage);
        onEvent?.({ type: 'assistant', iteration: i, content: assistantMessage.content, tool_calls: toolCalls });

        if (toolCalls.length === 0) {
            saveSession(sessionId, messages, maxSessionMessages);
            return { response: assistantMessage.content ?? '', trace, iterations: i + 1, truncated: false, provider, model };
        }

        for (const call of toolCalls) {
            const { content } = await invokeTool(call);
            const name = call.name;
            const rawPath = saveRawToolResponse(name, content);
            const slim = reduceToolResult(name, content, rawPath, maxToolResultItems, parseArgs(call.args));
            // Provider-specific tool-result framing (name vs tool_call_id).
            messages.push(formatToolResultMessage({ provider, toolCall: call, content: slim }));
            trace.push({
                tool: name,
                arguments: call.args,
                result: slim,
                raw_path: rawPath,
            });
            onEvent?.({ type: 'tool_result', name, content: slim, raw_path: rawPath });
        }
    }

    saveSession(sessionId, messages, maxSessionMessages);
    return {
        response: '(agent stopped: max iterations reached without a final answer)',
        trace,
        iterations: maxIterations,
        truncated: true,
        provider,
        model,
    };
}
