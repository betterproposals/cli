import { getContext } from './context.js';
import { assertParamLengths, assertRequestLength, byteLength, isPerValue, listMaxItems, DEFAULT_LIMITS } from './limits.js';

function encodeForm(body) {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
        // A form sends false as "false", that PHP reads as true: send 1/0
        if (typeof value === 'boolean') form.set(key, value ? '1' : '0');
        else if (value !== undefined) form.set(key, value);
    }
    return form.toString();
}

/**
 * Split pricing tables in the requests needed to stay within the API limits:
 * max tables and max line items per request, max request size. A table with
 * too many items is split in parts: the first one creates (or edits) the
 * table, the next ones add the other items to it in the following requests.
 *
 * @returns {Array<Array<{index: number, table: object, continues: boolean}>>}
 */
function splitPricingTables(tables, limits) {
    const maxTables = listMaxItems(limits, 'Tables');
    const maxItems = listMaxItems(limits, 'Tables.Items');
    // Leave room for the other parameters of the request
    const maxBytes = limits.request_max_length > 0 ? Math.floor(limits.request_max_length * 0.9) : Infinity;
    const size = (value) => byteLength(encodeForm({ Tables: JSON.stringify(value) }));

    const parts = [];
    tables.forEach((table, index) => {
        let items = table?.Items;
        if (typeof items === 'string') {
            try { items = JSON.parse(items); } catch { /* sent as it is */ }
        }

        if (!Array.isArray(items) || (items.length <= maxItems && size([table]) <= maxBytes)) {
            parts.push({ index, table, continues: false });
            return;
        }

        let slice = [];
        const pushSlice = () => {
            const continues = parts.some((part) => part.index === index);
            parts.push({ index, table: continues ? { Items: slice } : { ...table, Items: slice }, continues });
            slice = [];
        };

        for (const item of items) {
            if (slice.length > 0 && (slice.length >= maxItems || size([{ ...table, Items: [...slice, item] }]) > maxBytes)) {
                pushSlice();
            }
            slice.push(item);
        }
        pushSlice();
    });

    const requests = [];
    let current = [];
    for (const part of parts) {
        // A table continues in a following request, once its ID is known
        const tableInCurrent = current.some((p) => p.index === part.index);
        if (current.length > 0 && (tableInCurrent || current.length >= maxTables || size([...current.map((p) => p.table), part.table]) > maxBytes)) {
            requests.push(current);
            current = [];
        }
        current.push(part);
    }
    if (current.length > 0) requests.push(current);

    return requests;
}

async function request(method, path, { params = {}, body, skipLimitCheck = false } = {}, retry = true) {
    const context = getContext();
    const authHeaders = await context.getAuthHeaders();

    const url = new URL(path, context.baseUrl);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, value);
    }

    const options = {
        method,
        headers: { ...context.headers, ...authHeaders },
    };

    if (body) {
        // Single choke point for every write in the CLI: check the length
        // budget here rather than in each handler, so current and future
        // write tools are covered without repeating themselves.
        const limits = skipLimitCheck ? null : await getLimits();
        if (limits) assertParamLengths(body, limits);

        const form = encodeForm(body);
        if (limits) assertRequestLength(form, limits);

        options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        options.body = form;
    }

    const response = await fetch(url.toString(), options);

    if (response.status === 401 && retry && context.refreshAuth) {
        await context.refreshAuth();
        return request(method, path, { params, body, skipLimitCheck }, false);
    }

    // The API answers its errors (validation, limits, not found...) with an
    // error status code AND a message in the body: read the message so the
    // user (and the AI) know why the request failed
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not a JSON answer */ }

    if (!response.ok || data?.status === 'error') {
        if (typeof data?.message === 'string' && data.message !== '') {
            throw new Error(data.message);
        }
        throw new Error(`API error ${response.status}: ${response.statusText}`);
    }

    if (data === null) {
        throw new Error(`API error ${response.status}: invalid response`);
    }

    return data;
}

// Never throws and never blocks a real operation: an API too old to serve
// /settings/limits, a network failure, or an expired session all fall back to
// the conservative default. Being wrong here costs an extra round trip and a
// server-side 400; throwing here would break every write.
async function loadLimits() {
    try {
        const response = await settings.limits();
        return { ...DEFAULT_LIMITS, ...response.data, source: 'api' };
    } catch (error) {
        // lookup_error: why the standard limit is used, for the logs of a server
        // and for whoever calls api_limits
        return { ...DEFAULT_LIMITS, lookup_error: error.message };
    }
}

/**
 * The parameter limits in force for the authenticated account.
 *
 * What is remembered, and for how long, is up to the limits store of the
 * context (the stdio CLI keeps it for the process and warms it from disk, the
 * hosted server keeps it per account for a few minutes). Without a store the
 * limits are looked up on every call.
 */
export function getLimits() {
    const { limitsStore } = getContext();

    return limitsStore ? limitsStore.resolve(loadLimits) : loadLimits();
}

export const settings = {
    get() {
        return request('GET', '/settings');
    },

    // skipLimitCheck guards against recursion: getLimits() calls this, and the
    // check inside request() calls getLimits(). It is a GET with no body, so
    // the check would never fire anyway — but the guard makes that explicit.
    limits() {
        return request('GET', '/settings/limits', { skipLimitCheck: true });
    },

    brand() {
        return request('GET', '/settings/brand');
    },

    mergeTags({ page = 1, perPage = 10 } = {}) {
        return request('GET', '/settings/merge_tag', { params: { page, per_page: perPage } });
    },
};

export const currencies = {
    list({ page = 1, perPage = 10 } = {}) {
        return request('GET', '/currency', { params: { page, per_page: perPage } });
    },

    get(id) {
        return request('GET', `/currency/${id}`);
    },
};

export const companies = {
    list({ page = 1, perPage = 10 } = {}) {
        return request('GET', '/company', { params: { page, per_page: perPage } });
    },

    get(id) {
        return request('GET', `/company/${id}`);
    },

    create({ companyName } = {}) {
        return request('POST', '/company/create', {
            body: { CompanyName: companyName },
        });
    },
};

export const documentTypes = {
    list({ page = 1, perPage = 10 } = {}) {
        return request('GET', '/doctype', { params: { page, per_page: perPage } });
    },

    create({ typeName, typeColour } = {}) {
        return request('POST', '/doctype/create', {
            body: { TypeName: typeName, TypeColour: typeColour },
        });
    },
};

export const templates = {
    list({ page = 1, perPage = 10 } = {}) {
        return request('GET', '/template', { params: { page, per_page: perPage } });
    },

    get(id) {
        return request('GET', `/template/${id}`);
    },
};

// Content Library of the account: blocks (customblock, text, video, bigphoto),
// sections and pricing tables, to be added to documents with
// documents.block('library'), documents.librarySection() and
// documents.libraryPricingTable()
export const library = {
    // prebuilt: the prebuilt blocks and sections of Better Proposals instead of the account library
    list({ page = 1, perPage = 10, type, search, folder, prebuilt } = {}) {
        return request('GET', '/library', { params: { page, per_page: perPage, type, search, folder, prebuilt: prebuilt ? 1 : undefined } });
    },

    get(type, id) {
        return request('GET', `/library/${encodeURIComponent(type)}/${id}`);
    },
};

export const documents = {
    list({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/', { params: { page, per_page: perPage, type } });
    },

    listNew({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/new', { params: { page, per_page: perPage, type } });
    },

    listOpened({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/opened', { params: { page, per_page: perPage, type } });
    },

    listSent({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/sent', { params: { page, per_page: perPage, type } });
    },

    listSigned({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/signed', { params: { page, per_page: perPage, type } });
    },

    listPaid({ page = 1, perPage = 10, type } = {}) {
        return request('GET', '/proposal/paid', { params: { page, per_page: perPage, type } });
    },

    get(id) {
        return request('GET', `/proposal/${id}`);
    },

    count() {
        return request('GET', '/proposal/count');
    },

    createCover({ brandId, coverName, bgColour, headline, subheader, textColour, textAlign, buttonStyle, buttonText } = {}) {
        return request('POST', '/proposal/cover/create', {
            body: {
                BrandID: brandId,
                CoverName: coverName,
                BGColour: bgColour,
                Headline: headline,
                Subheader: subheader,
                TextColour: textColour,
                TextAlign: textAlign,
                ButtonStyle: buttonStyle,
                ButtonText: buttonText,
            },
        });
    },

    // nudgeCampaignId: the Nudge campaign of the new document, 0 for none;
    // omitted, the campaign of the template is used
    create({ company, cover, template, documentType, brand, currency, tax, taxLabel, taxAmount, contacts, mergeTags, nudgeCampaignId } = {}) {
        return request('POST', '/proposal/create', {
            body: {
                Company: company,
                Cover: cover,
                Template: template,
                DocumentType: documentType,
                Brand: brand,
                Currency: currency,
                Tax: tax,
                TaxLabel: taxLabel,
                TaxAmount: taxAmount,
                Contacts: contacts,
                MergeTags: mergeTags,
                NudgeCampaignID: nudgeCampaignId,
            },
        });
    },

    edit({ id, company, cover, documentType, brand, currency, tax, taxLabel, taxAmount, description, contacts, mergeTags } = {}) {
        return request('POST', '/proposal/edit', {
            body: {
                ID: id,
                Company: company,
                Cover: cover,
                DocumentType: documentType,
                Brand: brand,
                Currency: currency,
                Tax: tax,
                TaxLabel: taxLabel,
                TaxAmount: taxAmount,
                Description: description,
                Contacts: contacts,
                MergeTags: mergeTags,
            },
        });
    },

    editCover({ id, brandId, coverName, bgColour, headline, subheader, textColour, textAlign, buttonStyle, buttonText } = {}) {
        return request('POST', '/proposal/cover/edit', {
            body: {
                ID: id,
                BrandID: brandId,
                CoverName: coverName,
                BGColour: bgColour,
                Headline: headline,
                Subheader: subheader,
                TextColour: textColour,
                TextAlign: textAlign,
                ButtonStyle: buttonStyle,
                ButtonText: buttonText,
            },
        });
    },

    populate({ id, sections } = {}) {
        return request('POST', '/proposal/populate', {
            body: {
                ID: id,
                Sections: sections,
            },
        });
    },

    send({ id, subject, message, recipients, signOrder, password, justLinkGeneration } = {}) {
        return request('POST', '/proposal/send', {
            body: {
                ID: id,
                Subject: subject,
                Message: message,
                Recipients: recipients,
                SignOrder: signOrder,
                Password: password,
                JustLinkGeneration: justLinkGeneration,
            },
        });
    },

    // Single block versions of populate(): one block of one type per request,
    // released one type at a time (see DISABLED_TOOLS in tools.js)
    block(type, { id, section, position, ...fields } = {}) {
        return request('POST', `/proposal/block/${type}`, {
            body: {
                ID: id,
                Section: section,
                Position: position,
                ...fields,
            },
        });
    },

    // Pricing block, split in more requests when the tables or the line items
    // are more than the API accepts in a single request: the endpoint adds or
    // edits, so the following requests fill in the tables created by the
    // previous ones (their IDs come back in Block.TableIDs)
    async pricingBlock({ id, section, position, title, tables } = {}) {
        const limits = await getLimits();

        let parsed = tables;
        if (typeof tables === 'string') {
            try { parsed = JSON.parse(tables); } catch { parsed = null; }
        }

        const requests = (isPerValue(limits) && Array.isArray(parsed)) ? splitPricingTables(parsed, limits) : [];
        if (requests.length <= 1) {
            return this.block('pricing', { id, section, position, Title: title, Tables: tables });
        }

        // IDs of the tables, by position in the tables sent
        const tableIDs = [];
        let response;

        for (const [n, parts] of requests.entries()) {
            const body = parts.map((part) => (part.continues ? { ...part.table, ID: tableIDs[part.index] } : part.table));

            try {
                response = await this.block('pricing', {
                    id,
                    ...(n === 0 ? { section, position, Title: title } : {}),
                    Tables: JSON.stringify(body),
                });
            } catch (error) {
                throw new Error(
                    `${error.message} (request ${n + 1} of ${requests.length}: the previous requests were saved, ` +
                    `table IDs by position: ${JSON.stringify(tableIDs)})`
                );
            }

            const savedIDs = response.data?.Block?.TableIDs ?? [];
            parts.forEach((part, i) => {
                if (!part.continues) tableIDs[part.index] = savedIDs[i] ?? part.table.ID;
            });
        }

        response.data.Requests = requests.length;
        return response;
    },

    // Content Library section, added after the other sections of the document
    librarySection({ id, librarySectionId } = {}) {
        return request('POST', '/proposal/section/library', {
            body: {
                ID: id,
                LibrarySectionID: librarySectionId,
            },
        });
    },

    // Content Library pricing table, added to the pricing block of the
    // document (the block is added when the document doesn't have one)
    libraryPricingTable({ id, libraryPricingTableId, tablePosition, section, position } = {}) {
        return request('POST', '/proposal/block/pricing/library', {
            body: {
                ID: id,
                LibraryPricingTableID: libraryPricingTableId,
                TablePosition: tablePosition,
                Section: section,
                Position: position,
            },
        });
    },

    // Link generation only version of send()
    links({ id, recipients, signOrder, password } = {}) {
        return request('POST', '/proposal/links', {
            body: {
                ID: id,
                Recipients: recipients,
                SignOrder: signOrder,
                Password: password,
            },
        });
    },
};

// The JSON list parameters of Nudge (Stages, DocumentIDs) go as JSON strings,
// like the other JSON parameters; a list given as an array is encoded here
const jsonParam = (value) => (value === undefined || typeof value === 'string' ? value : JSON.stringify(value));

// Nudge, the follow-up campaigns: a campaign has two stages (1: sent, not
// opened; 2: opened, not signed) with emails due a delay after the stage
// starts. Sending a document starts a run of the stage for each contact, and
// each email of the run becomes a to-do (an action). Nudge never sends the
// emails: the user sends them and marks them as sent.
export const nudge = {
    status() {
        return request('GET', '/nudge/status');
    },

    mergeTags() {
        return request('GET', '/nudge/merge_tag');
    },

    premade() {
        return request('GET', '/nudge/premade');
    },

    // notifyInterval: daily, weekly or never
    editPreferences({ notifyInterval } = {}) {
        return request('POST', '/nudge/preferences/edit', { body: { NotifyInterval: notifyInterval } });
    },

    listCampaigns({ page = 1, perPage = 10, name } = {}) {
        return request('GET', '/nudge/campaign', { params: { page, per_page: perPage, Name: name } });
    },

    getCampaign(id) {
        return request('GET', `/nudge/campaign/${id}`);
    },

    // stages: [{Stage: 1|2, Emails: [{Name, Subject, Content, Delay, DelayUnit}]}]
    createCampaign({ name, stages, premadeStage1, premadeStage2 } = {}) {
        return request('POST', '/nudge/campaign/create', {
            body: { Name: name, Stages: jsonParam(stages), PremadeStage1: premadeStage1, PremadeStage2: premadeStage2 },
        });
    },

    editCampaign({ id, name } = {}) {
        return request('POST', '/nudge/campaign/edit', { body: { ID: id, Name: name } });
    },

    duplicateCampaign({ id } = {}) {
        return request('POST', '/nudge/campaign/duplicate', { body: { ID: id } });
    },

    // unassign: also remove the campaign from its documents and templates
    deleteCampaign({ id, unassign } = {}) {
        return request('POST', '/nudge/campaign/delete', { body: { ID: id, Unassign: unassign } });
    },

    addPremade({ id, stage, premadeId } = {}) {
        return request('POST', '/nudge/campaign/premade', { body: { ID: id, Stage: stage, PremadeID: premadeId } });
    },

    assignDocuments({ id, documentIds } = {}) {
        return request('POST', '/nudge/campaign/assign', { body: { ID: id, DocumentIDs: jsonParam(documentIds) } });
    },

    createEmail({ campaignId, stage, name, subject, content, delay, delayUnit } = {}) {
        return request('POST', '/nudge/email/create', {
            body: { CampaignID: campaignId, Stage: stage, Name: name, Subject: subject, Content: content, Delay: delay, DelayUnit: delayUnit },
        });
    },

    editEmail({ id, name, subject, content, delay, delayUnit } = {}) {
        return request('POST', '/nudge/email/edit', {
            body: { ID: id, Name: name, Subject: subject, Content: content, Delay: delay, DelayUnit: delayUnit },
        });
    },

    deleteEmail({ id } = {}) {
        return request('POST', '/nudge/email/delete', { body: { ID: id } });
    },

    getDocument(id) {
        return request('GET', `/proposal/nudge/${id}`);
    },

    assignDocument({ id, campaignId } = {}) {
        return request('POST', '/proposal/nudge/assign', { body: { ID: id, CampaignID: campaignId } });
    },

    unassignDocument({ id } = {}) {
        return request('POST', '/proposal/nudge/unassign', { body: { ID: id } });
    },

    assignTemplate({ id, campaignId } = {}) {
        return request('POST', '/template/nudge/assign', { body: { ID: id, CampaignID: campaignId } });
    },

    unassignTemplate({ id } = {}) {
        return request('POST', '/template/nudge/unassign', { body: { ID: id } });
    },

    // tab: today (default, overdue included), overdue, upcoming or past;
    // teamId: a team ID, or "none" for the users without a team
    listActions({ page = 1, perPage = 10, tab, userId, teamId, documentTypeId, campaignId, documentId } = {}) {
        return request('GET', '/nudge/action', {
            params: {
                page, per_page: perPage, Tab: tab, UserID: userId, TeamID: teamId,
                DocumentTypeID: documentTypeId, CampaignID: campaignId, DocumentID: documentId,
            },
        });
    },

    getAction(id) {
        return request('GET', `/nudge/action/${id}`);
    },

    markSent({ id } = {}) {
        return request('POST', '/nudge/action/sent', { body: { ID: id } });
    },

    skip({ id } = {}) {
        return request('POST', '/nudge/action/skip', { body: { ID: id } });
    },

    // updateOriginal: save the subject and content to the campaign email instead
    editAction({ id, title, subject, content, delay, delayUnit, updateOriginal } = {}) {
        return request('POST', '/nudge/action/edit', {
            body: {
                ID: id, Title: title, Subject: subject, Content: content,
                Delay: delay, DelayUnit: delayUnit, UpdateOriginal: updateOriginal,
            },
        });
    },

    stopRun({ id } = {}) {
        return request('POST', '/nudge/run/stop', { body: { ID: id } });
    },

    resumeRun({ id } = {}) {
        return request('POST', '/nudge/run/resume', { body: { ID: id } });
    },

    // from and to: dates like 2026-01-31 (UTC), filtering on the start of the runs
    stats({ campaignId, userId, from, to } = {}) {
        return request('GET', '/nudge/stats', { params: { CampaignID: campaignId, UserID: userId, From: from, To: to } });
    },
};
