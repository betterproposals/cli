import { z } from 'zod';
import { companies, currencies, documents, documentTypes, getLimits, library, nudge, settings, templates } from './api.js';
import { jsonLimitNote, valueLimitNote } from './limits.js';

// Single source of truth for the tools exposed by the stdio MCP server
// (`src/stdio/mcp.js`), the hosted MCP server (`src/http/server.js`) and the
// Llama agent loop (`src/stdio/ai.js`). Each tool is { name, description,
// inputSchema (zod raw shape), annotations, handler }. Handlers throw on
// failure; consumers wrap errors in their protocol's error shape.

const pageSchema = z.number().int().positive().optional().default(1).describe('Page number');
const perPageSchema = z.number().int().positive().max(50).optional().default(10).describe('Results per page (maximum 50)');
const typeSchema = z.number().int().optional().describe(
    'Document type filter ID. ' +
    'Built-in types: 1=Proposals, 2=Quotes, 3=Brochures, 4=Statements of Work, ' +
    '5=Contracts, 6=Sign offs, 7=Job Offers. ' +
    'Users may also have custom types — use the document_types_list tool to discover them.'
);

// The list endpoints attach the pricing tables to every document, which makes an
// answer many times larger. Lists leave them out, documents_get has them.
export function withoutPriceTables(answer) {
    if (!Array.isArray(answer?.data)) return answer;
    return { ...answer, data: answer.data.map(({ PriceTables, ...document }) => document) };
}

const listHandler = (method) => async ({ page, per_page, type }) =>
    withoutPriceTables(await documents[method]({ page, perPage: per_page, type }));

const pagination = { page: pageSchema, per_page: perPageSchema };
const paginationWithType = { ...pagination, type: typeSchema };

// Every parameter sent to a write tool is capped independently by the API. The
// number is per-account and only known after an async lookup, so the schemas
// carry it as advisory description text rather than a zod .max() — a static cap
// baked in at module load would be wrong for allow-listed accounts. The real
// enforcement happens in api.js against the live value.
//
// LIMIT_NOTE is that text for a single value. JSON_LIMIT_NOTE is the one for
// the JSON-string fields, whose measure depends on the API version: value by
// value (per_value) or as ONE parameter sharing a single budget (per_parameter).
const toolDefinitions = ({ LIMIT_NOTE, JSON_LIMIT_NOTE }) => [
    {
        name: 'documents_list',
        description: 'List all documents',
        inputSchema: paginationWithType,
        handler: listHandler('list'),
    },
    {
        name: 'documents_list_new',
        description: 'List new documents',
        inputSchema: paginationWithType,
        handler: listHandler('listNew'),
    },
    {
        name: 'documents_list_opened',
        description: 'List opened documents',
        inputSchema: paginationWithType,
        handler: listHandler('listOpened'),
    },
    {
        name: 'documents_list_sent',
        description: 'List sent documents',
        inputSchema: paginationWithType,
        handler: listHandler('listSent'),
    },
    {
        name: 'documents_list_signed',
        description: 'List signed documents',
        inputSchema: paginationWithType,
        handler: listHandler('listSigned'),
    },
    {
        name: 'documents_list_paid',
        description: 'List paid documents',
        inputSchema: paginationWithType,
        handler: listHandler('listPaid'),
    },
    {
        name: 'documents_get',
        description: 'Get a single document by ID, with the link to open it in the editor of the app (Editor)',
        inputSchema: { id: z.number().int().positive().describe('Document ID') },
        handler: ({ id }) => documents.get(id),
    },
    {
        name: 'documents_count',
        description: 'Get total document count',
        inputSchema: {},
        handler: () => documents.count(),
    },
    {
        name: 'documents_create',
        description: 'Create a new document. The response contains the link to open it in the editor of the app (Editor): always give it to the user, so they can check and edit the document before sending it',
        inputSchema: {
            company: z.string().describe('Company ID or name. Creates a new company if the name is not found.'),
            cover: z.number().int().optional().describe('Cover ID'),
            template: z.number().int().optional().describe('Template ID to copy from'),
            document_type: z.string().optional().describe('Document type ID or name'),
            brand: z.number().int().optional().describe('Brand ID (uses default brand if omitted)'),
            currency: z.string().length(3).optional().describe('Currency 3-letter code, e.g. USD'),
            tax: z.string().optional().describe('Enable tax'),
            tax_label: z.string().optional().describe('Tax label'),
            tax_amount: z.string().optional().describe('Tax amount'),
            contacts: z.string().optional().describe('Contacts as JSON array, e.g. [{"FirstName":"Jane","Email":"jane@example.com"}]' + JSON_LIMIT_NOTE),
            merge_tags: z.string().optional().describe('Merge tags as JSON array, e.g. [{"tag":"my_tag","value":"My Value"}]' + JSON_LIMIT_NOTE),
            nudge_campaign_id: z.number().int().min(0).optional().describe('Nudge campaign of the document, started when it is sent (IDs from nudge_campaigns_list; needs a Nudge seat, see nudge_status); 0 for none. Omit to use the campaign of the template'),
        },
        handler: ({ company, cover, template, document_type, brand, currency, tax, tax_label, tax_amount, contacts, merge_tags, nudge_campaign_id }) =>
            documents.create({
                company, cover, template,
                documentType: document_type,
                brand, currency, tax,
                taxLabel: tax_label,
                taxAmount: tax_amount,
                contacts, mergeTags: merge_tags,
                nudgeCampaignId: nudge_campaign_id,
            }),
    },
    {
        name: 'documents_edit',
        description: 'Edit an existing document. Only the provided fields are changed. When contacts are provided they replace the existing ones; contacts that already signed are never removed or modified. The response contains the link to open the document in the editor of the app (Editor).',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            company: z.string().optional().describe('Company ID or name. Creates a new company if the name is not found.'),
            cover: z.number().int().optional().describe('Cover ID'),
            document_type: z.string().optional().describe('Document type ID or name'),
            brand: z.number().int().optional().describe('Brand ID'),
            currency: z.string().length(3).optional().describe('Currency 3-letter code, e.g. USD'),
            tax: z.string().optional().describe('Enable tax'),
            tax_label: z.string().optional().describe('Tax label'),
            tax_amount: z.string().optional().describe('Tax amount'),
            description: z.string().optional().describe('Document description'),
            contacts: z.string().optional().describe('Contacts as JSON array, replaces the existing ones, e.g. [{"FirstName":"Jane","Surname":"Doe","Email":"jane@example.com","Signature":true}]'),
            merge_tags: z.string().optional().describe('Merge tags as JSON array, e.g. [{"tag":"my_tag","value":"My Value"}]' + JSON_LIMIT_NOTE),
        },
        handler: ({ id, company, cover, document_type, brand, currency, tax, tax_label, tax_amount, description, contacts, merge_tags }) =>
            documents.edit({
                id, company, cover,
                documentType: document_type,
                brand, currency, tax,
                taxLabel: tax_label,
                taxAmount: tax_amount,
                description,
                contacts, mergeTags: merge_tags,
            }),
    },
    {
        name: 'documents_populate',
        description: 'Populate a document with sections and blocks, like the editor does. Each section becomes a page and can contain blocks of type: content (HTML content block), image (full width image), video, pricing (pricing block with tables and line items), acceptance (signing block) and library (Content Library element). A document can have only one pricing block and one acceptance block.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            sections: z.string().describe(
                'Sections as JSON array. Each section: {"Name":"Introduction","Blocks":[...]}. Blocks by type: ' +
                '{"Type":"content","Content":"<p>HTML</p>","Colour":"FFFFFF","TextColour":"2D2D2D"} (Content can be an array of 2 strings for two columns); ' +
                '{"Type":"image","ImageSrc":"https://...","AltText":"..."}; ' +
                '{"Type":"video","VideoType":"youtube|vimeo|wistia|upload","VideoSrc":"https://...","Layout":0}; ' +
                '{"Type":"pricing","Tables":[{"Title":"...","Items":[{"Label":"...","Description":"...","UnitCost":100,"Quantity":1,"RecurringType":"one-off|monthly|quarterly|annual","Optional":false}]}]}; ' +
                '{"Type":"acceptance","SignType":0,"ButtonText":"Sign Document","SignatureStatement":"..."}; ' +
                '{"Type":"library","LibraryElementID":123,"LibraryElementType":"customblock|text|video|bigphoto"}'
            ),
        },
        handler: ({ id, sections }) => documents.populate({ id, sections }),
    },
    {
        name: 'documents_send',
        description: 'Send a document to its recipients by email, each one receiving their personal link. Recipients that already signed cannot be removed or modified. If recipients is omitted, the document is sent to its existing contacts. Sending counts towards the monthly sending limit of the plan.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            subject: z.string().optional().describe('Email subject line. Supports merge tags like {{company_name}} and {{first_name}}. Omit to use the subject saved on the document or the brand default'),
            message: z.string().optional().describe('Personal message included in the email. Supports merge tags. Omit to use the message saved on the document or the brand default'),
            recipients: z.string().optional().describe('Recipients as JSON array (max 25), e.g. [{"FirstName":"Jane","Surname":"Doe","Email":"jane@example.com","RequiredToSign":true}]. Omit to send to the existing contacts.'),
            sign_order: z.boolean().optional().describe('When true, recipients must sign in the order they appear. Omit to keep the sign order saved on the document'),
            password: z.string().optional().describe('Password protection for the document. Omit to keep the password saved on the document, send an empty string to remove it'),
            just_link_generation: z.boolean().optional().describe('When true, only generates the personal links without sending emails (default: false)'),
        },
        handler: ({ id, subject, message, recipients, sign_order, password, just_link_generation }) =>
            documents.send({
                id, subject, message, recipients,
                signOrder: sign_order,
                password,
                justLinkGeneration: just_link_generation,
            }),
    },
    {
        name: 'documents_block_content',
        description: 'Add a content block (HTML, one or two columns) to a document, like the editor does. The block goes in an existing section (section = section ID), in a new section (section = name) or in a new untitled section, at the end of the section or at the given position.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Position of the block in the section, starting from 1. Omit to append it at the end'),
            content: z.string().optional().describe('HTML content of the block, e.g. "<h2>Title</h2><p>Text</p>" (default: "<p>Start writing</p>")'),
            colour: z.string().optional().describe('Background colour hex without # (default: F5F5F5)'),
            text_colour: z.string().optional().describe('Text colour hex without # (default: 333333)'),
            wide: z.boolean().optional().describe('Wide block (default: false)'),
        },
        handler: ({ id, section, position, content, colour, text_colour, wide }) =>
            documents.block('content', { id, section, position, Content: content, Colour: colour, TextColour: text_colour, Wide: wide }),
    },
    {
        name: 'documents_block_image',
        description: 'Add a full width image block to a document, like the editor does. The block goes in an existing section (section = section ID), in a new section (section = name) or in a new untitled section, at the end of the section or at the given position.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Position of the block in the section, starting from 1. Omit to append it at the end'),
            image_src: z.string().optional().describe('URL of the image'),
            alt_text: z.string().optional().describe('Alternative text of the image'),
        },
        handler: ({ id, section, position, image_src, alt_text }) =>
            documents.block('image', { id, section, position, ImageSrc: image_src, AltText: alt_text }),
    },
    {
        name: 'documents_block_video',
        description: 'Add a video block to a document, like the editor does. The block goes in an existing section (section = section ID), in a new section (section = name) or in a new untitled section, at the end of the section or at the given position.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Position of the block in the section, starting from 1. Omit to append it at the end'),
            video_type: z.enum(['youtube', 'vimeo', 'wistia', 'upload']).optional().describe('Video provider'),
            video_src: z.string().optional().describe('URL of the video'),
            layout: z.number().int().min(0).max(2).optional().describe('0 normal, 1 wide, 2 full width (default: 0)'),
            bg_colour: z.string().optional().describe('Background colour hex without #'),
        },
        handler: ({ id, section, position, video_type, video_src, layout, bg_colour }) =>
            documents.block('video', { id, section, position, VideoType: video_type, VideoSrc: video_src, Layout: layout, BGColour: bg_colour }),
    },
    {
        name: 'documents_block_pricing',
        description: 'Add the pricing block to a document or, when the document already has one (e.g. created from a template), edit it: same tool for adding and updating pricing tables and line items. Tables and items without an ID are created; with an ID (returned by this tool and by documents_get PriceTables) they are updated, or deleted with "Delete": true. Changing UnitCost or Quantity of an item recalculates its total, changing Cost recalculates its unit cost. Quote totals are recalculated. When the tables or line items are more than the API accepts in a single request they are sent automatically with more requests. Returns the resulting PriceTables with IDs and the link to open the document in the editor of the app (Editor).',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Used only when the block is added: existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Used only when the block is added: position of the block in the section, starting from 1. Omit to append it at the end'),
            title: z.string().optional().describe('Title of the pricing block'),
            tables: z.string().optional().describe(
                'Pricing tables as JSON array. New table: {"Title":"Services","Items":[{"Label":"Website design","Description":"...","UnitCost":1000,"Quantity":1,"RecurringType":"one-off|monthly|quarterly|annual","Optional":false}]}. ' +
                'Edit existing table/items: {"ID":444,"Title":"New title","Items":[{"ID":555,"UnitCost":1200},{"ID":556,"Delete":true},{"Label":"New item","UnitCost":300}]}. Delete a table: {"ID":444,"Delete":true}.' + JSON_LIMIT_NOTE
            ),
        },
        handler: ({ id, section, position, title, tables }) =>
            documents.pricingBlock({ id, section, position, title, tables }),
    },
    {
        name: 'documents_block_acceptance',
        description: 'Add the acceptance (signing) block to a document, like the editor does. A document can have only one acceptance block. The block goes in an existing section (section = section ID), in a new section (section = name) or in a new untitled section, at the end of the section or at the given position.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Position of the block in the section, starting from 1. Omit to append it at the end'),
            sign_type: z.number().int().min(0).max(1).optional().describe('0 signature, 1 acceptance button (default: 0)'),
            button_text: z.string().optional().describe('Text of the button'),
            signature_statement: z.string().optional().describe('Statement shown next to the signature'),
            options: z.string().optional().describe('Options the client can choose from, as JSON array of strings'),
        },
        handler: ({ id, section, position, sign_type, button_text, signature_statement, options }) =>
            documents.block('acceptance', { id, section, position, SignType: sign_type, ButtonText: button_text, SignatureStatement: signature_statement, Options: options }),
    },
    {
        name: 'library_list',
        description: 'List the items of the user\'s Content Library, newest first: blocks saved from their documents and templates (type customblock content block, text, video, bigphoto full width image), whole sections (section) and pricing tables (pricing_table). Each item has its ID, Type, Name, folder and a short Preview of its content. With prebuilt it lists the ready-made prebuilt blocks and sections instead. Use it to find the content the user already wrote and reuse it in documents with documents_block_library, documents_section_library and documents_pricing_table_library, instead of writing new content.',
        inputSchema: {
            ...pagination,
            type: z.enum(['customblock', 'text', 'video', 'bigphoto', 'section', 'pricing_table']).optional().describe('Only items of this type. Omit for all the types'),
            search: z.string().optional().describe('Only items whose name contains this text (for sections also the section name)'),
            folder: z.number().int().positive().optional().describe('Only items in this Content Library folder ID (FolderID of the items)'),
            prebuilt: z.boolean().optional().describe('When true, list the prebuilt blocks and sections of Better Proposals (ready-made designs of the Prebuilt panels of the editor, by Category) instead of the user\'s Content Library. They are added to documents with the same tools. Search also matches their category; folder cannot be used'),
        },
        handler: ({ page, per_page, type, search, folder, prebuilt }) => library.list({ page, perPage: per_page, type, search, folder, prebuilt }),
    },
    {
        name: 'library_get',
        description: 'Get a Content Library item (also a prebuilt block or section) with its full content: the HTML and settings of a block, the blocks of a section, the line items of a pricing table. Use it to check an item before adding it to a document.',
        inputSchema: {
            type: z.enum(['customblock', 'text', 'video', 'bigphoto', 'section', 'pricing_table']).describe('Type of the item, as returned by library_list'),
            id: z.number().int().positive().describe('ID of the item, as returned by library_list'),
        },
        handler: ({ type, id }) => library.get(type, id),
    },
    {
        name: 'documents_block_library',
        description: 'Add a block of the Content Library (an item of type customblock, text, video or bigphoto from library_list) to a document, like the editor does: the block keeps the content and settings saved in the library. The block goes in an existing section (section = section ID), in a new section (section = name) or in a new untitled section, at the end of the section or at the given position. The response contains the link to open the document in the editor of the app (Editor).',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Position of the block in the section, starting from 1. Omit to append it at the end'),
            library_element_id: z.number().int().positive().describe('ID of the Content Library block (library_list ID)'),
            library_element_type: z.enum(['customblock', 'text', 'video', 'bigphoto']).describe('Type of the Content Library block (library_list Type)'),
        },
        handler: ({ id, section, position, library_element_id, library_element_type }) =>
            documents.block('library', { id, section, position, LibraryElementID: library_element_id, LibraryElementType: library_element_type }),
    },
    {
        name: 'documents_section_library',
        description: 'Add a section of the Content Library (an item of type section from library_list) to a document, like the editor does: a new section after the existing ones, with the name and all the blocks of the library section. The response contains the new section ID (PageID), its blocks and the link to open the document in the editor of the app (Editor).',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            library_section_id: z.number().int().positive().describe('ID of the Content Library section (library_list ID of an item of type section)'),
        },
        handler: ({ id, library_section_id }) =>
            documents.librarySection({ id, librarySectionId: library_section_id }),
    },
    {
        name: 'documents_pricing_table_library',
        description: 'Add a pricing table of the Content Library (an item of type pricing_table from library_list) to the pricing block of a document, like the editor does: the table is copied with all its line items, then it can be changed with documents_block_pricing using the returned table ID. When the document has no pricing block yet, the block is added with the table in it. Quote totals are recalculated. Returns the resulting PriceTables with IDs and the link to open the document in the editor of the app (Editor).',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            library_pricing_table_id: z.number().int().positive().describe('ID of the Content Library pricing table (library_list ID of an item of type pricing_table)'),
            table_position: z.number().int().positive().optional().describe('Position of the table among the tables of the pricing block, starting from 1. Omit to append it after the last table'),
            section: z.union([z.number().int().positive(), z.string()]).optional().describe('Used only when the document has no pricing block and it is added: existing section ID or name of a new section. Omit for a new untitled section'),
            position: z.number().int().positive().optional().describe('Used only when the document has no pricing block and it is added: position of the block in the section, starting from 1. Omit to append it at the end'),
        },
        handler: ({ id, library_pricing_table_id, table_position, section, position }) =>
            documents.libraryPricingTable({
                id,
                libraryPricingTableId: library_pricing_table_id,
                tablePosition: table_position,
                section,
                position,
            }),
    },
    {
        name: 'documents_links',
        description: 'Generate the personal link of every recipient of a document WITHOUT sending any email, so the user can deliver the links. Recipients are saved as document contacts; recipients that already signed cannot be removed or modified. If recipients is omitted, the links are generated for the existing contacts. Counts as a send towards the monthly sending limit of the plan and follows the same rules as the send page. Always give the user the editor link (Editor, returned when the document is created, edited or read) and let them check the document before generating the links.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            recipients: z.string().optional().describe('Recipients as JSON array (max 25), e.g. [{"FirstName":"Jane","Surname":"Doe","Email":"jane@example.com","RequiredToSign":true}]. Omit to use the existing contacts.'),
            sign_order: z.boolean().optional().describe('When true, recipients must sign in the order they appear. Omit to keep the sign order saved on the document'),
            password: z.string().optional().describe('Password protection for the document. Omit to keep the password saved on the document, send an empty string to remove it'),
        },
        handler: ({ id, recipients, sign_order, password }) =>
            documents.links({ id, recipients, signOrder: sign_order, password }),
    },
    {
        name: 'documents_create_cover',
        description: 'Create a document cover',
        inputSchema: {
            brand_id: z.number().int().optional().describe('Brand ID'),
            cover_name: z.string().optional().describe('Cover name (default: Untitled)' + LIMIT_NOTE),
            bg_colour: z.string().optional().describe('Background colour hex (default: 111111)'),
            headline: z.string().optional().describe('Headline text' + LIMIT_NOTE),
            subheader: z.string().optional().describe('Subheader text' + LIMIT_NOTE),
            text_colour: z.string().optional().describe('Text colour hex (default: ffffff)'),
            text_align: z.string().optional().describe('Text alignment (default: left)'),
            button_style: z.string().optional().describe('Button style (default: round)'),
            button_text: z.string().optional().describe('Button text' + LIMIT_NOTE),
        },
        handler: ({ brand_id, cover_name, bg_colour, headline, subheader, text_colour, text_align, button_style, button_text }) =>
            documents.createCover({
                brandId: brand_id, coverName: cover_name, bgColour: bg_colour,
                headline, subheader, textColour: text_colour,
                textAlign: text_align, buttonStyle: button_style, buttonText: button_text,
            }),
    },
    {
        name: 'documents_edit_cover',
        description: 'Edit a document cover. Only the provided fields are changed.',
        inputSchema: {
            id: z.number().int().positive().describe('Cover ID'),
            brand_id: z.number().int().optional().describe('Brand ID'),
            cover_name: z.string().optional().describe('Cover name'),
            bg_colour: z.string().optional().describe('Background colour hex'),
            headline: z.string().optional().describe('Headline text'),
            subheader: z.string().optional().describe('Subheader text'),
            text_colour: z.string().optional().describe('Text colour hex'),
            text_align: z.string().optional().describe('Text alignment'),
            button_style: z.string().optional().describe('Button style'),
            button_text: z.string().optional().describe('Button text'),
        },
        handler: ({ id, brand_id, cover_name, bg_colour, headline, subheader, text_colour, text_align, button_style, button_text }) =>
            documents.editCover({
                id, brandId: brand_id, coverName: cover_name, bgColour: bg_colour,
                headline, subheader, textColour: text_colour,
                textAlign: text_align, buttonStyle: button_style, buttonText: button_text,
            }),
    },
    {
        name: 'settings_get',
        description: 'Get account settings',
        inputSchema: {},
        handler: () => settings.get(),
    },
    {
        name: 'settings_brand',
        description: 'Get brand settings',
        inputSchema: {},
        handler: () => settings.brand(),
    },
    {
        name: 'settings_merge_tags',
        description: 'Get custom merge tags',
        inputSchema: pagination,
        handler: ({ page, per_page }) => settings.mergeTags({ page, perPage: per_page }),
    },
    {
        name: 'currencies_list',
        description: 'List all currencies',
        inputSchema: pagination,
        handler: ({ page, per_page }) => currencies.list({ page, perPage: per_page }),
    },
    {
        name: 'currencies_get',
        description: 'Get a single currency by ID',
        inputSchema: { id: z.number().int().positive().describe('Currency ID') },
        handler: ({ id }) => currencies.get(id),
    },
    {
        name: 'companies_list',
        description: 'List all companies',
        inputSchema: pagination,
        handler: ({ page, per_page }) => companies.list({ page, perPage: per_page }),
    },
    {
        name: 'companies_get',
        description: 'Get a single company by ID',
        inputSchema: { id: z.number().int().positive().describe('Company ID') },
        handler: ({ id }) => companies.get(id),
    },
    {
        name: 'companies_create',
        description: 'Create a new company',
        inputSchema: { company_name: z.string().describe('Company name' + LIMIT_NOTE) },
        handler: ({ company_name }) => companies.create({ companyName: company_name }),
    },
    {
        name: 'document_types_list',
        description: 'List all custom document types created by the user',
        inputSchema: pagination,
        handler: ({ page, per_page }) => documentTypes.list({ page, perPage: per_page }),
    },
    {
        name: 'document_types_create',
        description: 'Create a new document type',
        inputSchema: {
            type_name: z.string().describe('Document type name' + LIMIT_NOTE),
            type_colour: z.string().optional().describe('Colour hex code (default: #01A3EF)'),
        },
        handler: ({ type_name, type_colour }) => documentTypes.create({ typeName: type_name, typeColour: type_colour }),
    },
    {
        name: 'templates_list',
        description: 'List all templates',
        inputSchema: pagination,
        handler: ({ page, per_page }) => templates.list({ page, perPage: per_page }),
    },
    {
        name: 'templates_get',
        description: 'Get a single template by ID',
        inputSchema: { id: z.number().int().positive().describe('Template ID') },
        handler: ({ id }) => templates.get(id),
    },
    // Nudge: follow-up campaigns. A campaign has two stages, 1 (sent, not
    // opened) and 2 (opened, not signed). Sending a document with a campaign
    // starts a run of the stage for each contact; each email of the run is a
    // to-do (an action) due a delay after the stage starts. Nudge never sends
    // emails: the user sends them from their own email and marks them as sent.
    {
        name: 'nudge_status',
        description: 'Check Nudge, the follow-up campaigns: whether the account has it, whether the user has a Nudge seat and may edit campaigns, the seats used and how often the user gets the Nudge digest email. Every other nudge tool needs a seat: call this first when one is refused.',
        inputSchema: {},
        handler: () => nudge.status(),
    },
    {
        name: 'nudge_merge_tags',
        description: 'List the merge tags that can be used in Nudge emails: the custom merge tags of the account (with their fallback), the standard tags like {{first_name}} and {{company_name}}, and {{link_to_document}}, the personal link of the contact to the document.',
        inputSchema: {},
        handler: () => nudge.mergeTags(),
    },
    {
        name: 'nudge_premade_list',
        description: 'List the premade Nudge email sequences of Better Proposals, with the stage each one is written for (1: sent, not opened; 2: opened, not signed) and their emails. Their IDs fill a stage of a campaign.',
        inputSchema: {},
        handler: () => nudge.premade(),
    },
    {
        name: 'nudge_campaigns_list',
        description: 'List the Nudge campaigns of the account, newest first, with the number of emails of each stage, the documents and templates they are assigned to and the runs in progress.',
        inputSchema: {
            ...pagination,
            name: z.string().optional().describe('Only the campaigns with this text in their name'),
        },
        handler: ({ page, per_page, name }) => nudge.listCampaigns({ page, perPage: per_page, name }),
    },
    {
        name: 'nudge_campaigns_get',
        description: 'Get a Nudge campaign with the emails of both stages (name, subject, content with merge tags, delay from the start of the stage) and the templates it is assigned to.',
        inputSchema: { id: z.number().int().positive().describe('Campaign ID') },
        handler: ({ id }) => nudge.getCampaign(id),
    },
    {
        name: 'documents_nudge_get',
        description: 'Get the Nudge campaign of a document and its runs: one per contact and stage, with every email of the run, its due date and its status (overdue, due_today, upcoming, sent, skipped, not_sent_opened, not_sent_signed, stopped, lost, all_signed, won, no_due_date), and when the contact last opened the document.',
        inputSchema: { id: z.number().int().positive().describe('Document ID') },
        handler: ({ id }) => nudge.getDocument(id),
    },
    {
        name: 'nudge_actions_list',
        description: 'The Nudge to-do list: the follow-up emails of the documents the user can see, one per row, with the contact, the document, the campaign, the due date and the status. RecentlyOpened is true when the contact opened the document in the last hour, a good moment to follow up. Use nudge_actions_get for an email ready to send.',
        inputSchema: {
            ...pagination,
            tab: z.enum(['today', 'overdue', 'upcoming', 'past']).optional().describe('today (default): due by the end of today (UTC), overdue ones included; overdue: past due only; upcoming: due after today; past: sent, skipped or not sent, latest first'),
            user_id: z.number().int().positive().optional().describe('Only the documents owned by this user'),
            team_id: z.union([z.number().int().positive(), z.literal('none')]).optional().describe('Only the documents of the users of this team, or "none" for the users without a team'),
            document_type_id: z.number().int().positive().optional().describe('Only the documents of this document type'),
            campaign_id: z.number().int().positive().optional().describe('Only the emails of this campaign'),
            document_id: z.number().int().positive().optional().describe('Only the emails of this document'),
        },
        handler: ({ page, per_page, tab, user_id, team_id, document_type_id, campaign_id, document_id }) =>
            nudge.listActions({
                page, perPage: per_page, tab,
                userId: user_id, teamId: team_id, documentTypeId: document_type_id,
                campaignId: campaign_id, documentId: document_id,
            }),
    },
    {
        name: 'nudge_actions_get',
        description: 'Get a Nudge email ready to send: Subject and Content with the merge tags filled in for the contact, the email address of the contact (Recipient), and DocumentLink, their personal link to the document. Nudge never sends emails: give the user the recipient, subject and content to send from their own email. SubjectTemplate and ContentTemplate keep the merge tags, for changing the email; MissingMergeTags lists the tags with no value for this contact, left in the text as they are: warn the user about them.',
        inputSchema: { id: z.number().int().positive().describe('ID of the email in the to-do list') },
        handler: ({ id }) => nudge.getAction(id),
    },
    {
        name: 'nudge_stats',
        description: 'Nudge stats for the account (Totals) and per campaign: runs in progress, ended and removed; emails sent, skipped, waiting and overdue, and not sent by reason; the emails sent that the contact followed by opening the document within 48 hours; documents won, lost and still open, and the average days from the first run to signing.',
        inputSchema: {
            campaign_id: z.number().int().positive().optional().describe('Only this campaign'),
            user_id: z.number().int().positive().optional().describe('Only the documents owned by this user'),
            from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Only the runs started on or after this date, like 2026-01-31 (UTC)'),
            to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Only the runs started on or before this date, like 2026-12-31 (UTC)'),
        },
        handler: ({ campaign_id, user_id, from, to }) => nudge.stats({ campaignId: campaign_id, userId: user_id, from, to }),
    },
    {
        name: 'nudge_preferences_edit',
        description: 'Set how often the user gets the Nudge digest email with the follow-up emails due.',
        inputSchema: {
            notify_interval: z.enum(['daily', 'weekly', 'never']).describe('How often the digest email arrives'),
        },
        handler: ({ notify_interval }) => nudge.editPreferences({ notifyInterval: notify_interval }),
    },
    {
        name: 'nudge_campaigns_create',
        description: 'Create a Nudge campaign. Fill its stages with your own emails (stages), with a premade sequence (premade_stage_1, premade_stage_2, see nudge_premade_list), or leave them empty and add emails with nudge_emails_create. Merge tags (see nudge_merge_tags) can be used in the subject and content. Needs the Nudge permission. Returns the campaign with its emails.',
        inputSchema: {
            name: z.string().describe('Campaign name, up to 191 characters'),
            stages: z.string().optional().describe(
                'Stages as JSON array, e.g. [{"Stage":1,"Emails":[{"Name":"Check-in","Subject":"Did you get our proposal, {{first_name}}?",' +
                '"Content":"Hi {{first_name}}, here it is again: {{link_to_document}}","Delay":3,"DelayUnit":"days"}]}]. ' +
                'Stage 1 runs from sending until the contact opens the document, stage 2 from opening until signing. ' +
                'Each email: Content (required, plain text, max 1850 characters), Subject, Name, Delay (1 to 99, from the start of the stage) ' +
                'with DelayUnit (hours, days, weeks or months); without a delay an email comes one unit after the previous one.' + JSON_LIMIT_NOTE
            ),
            premade_stage_1: z.number().int().positive().optional().describe('ID of a premade sequence for stage 1, instead of its emails in stages'),
            premade_stage_2: z.number().int().positive().optional().describe('ID of a premade sequence for stage 2, instead of its emails in stages'),
        },
        handler: ({ name, stages, premade_stage_1, premade_stage_2 }) =>
            nudge.createCampaign({ name, stages, premadeStage1: premade_stage_1, premadeStage2: premade_stage_2 }),
    },
    {
        name: 'nudge_campaigns_edit',
        description: 'Rename a Nudge campaign. Needs the Nudge permission.',
        inputSchema: {
            id: z.number().int().positive().describe('Campaign ID'),
            name: z.string().describe('New campaign name, up to 191 characters'),
        },
        handler: ({ id, name }) => nudge.editCampaign({ id, name }),
    },
    {
        name: 'nudge_campaigns_duplicate',
        description: 'Copy a Nudge campaign with the emails of both stages, named "<name> (copy)". The templates it is assigned to are not copied. Needs the Nudge permission.',
        inputSchema: { id: z.number().int().positive().describe('Campaign ID') },
        handler: ({ id }) => nudge.duplicateCampaign({ id }),
    },
    {
        name: 'nudge_campaigns_delete',
        description: 'Delete a Nudge campaign. Runs already in progress keep going, as in the app. With unassign, the campaign is also removed from every document and template of the account it is assigned to. Needs the Nudge permission. Confirm with the user before deleting.',
        inputSchema: {
            id: z.number().int().positive().describe('Campaign ID'),
            unassign: z.boolean().optional().describe('Also remove the campaign from its documents and templates (default: false)'),
        },
        handler: ({ id, unassign }) => nudge.deleteCampaign({ id, unassign }),
    },
    {
        name: 'nudge_campaigns_add_premade',
        description: 'Fill an empty stage of a Nudge campaign with a premade sequence written for that stage (see nudge_premade_list). Runs already in progress do not get these emails. Needs the Nudge permission.',
        inputSchema: {
            id: z.number().int().positive().describe('Campaign ID'),
            stage: z.union([z.literal(1), z.literal(2)]).describe('1 (sent, not opened) or 2 (opened, not signed); the stage must have no emails'),
            premade_id: z.number().int().positive().describe('ID of the premade sequence'),
        },
        handler: ({ id, stage, premade_id }) => nudge.addPremade({ id, stage, premadeId: premade_id }),
    },
    {
        name: 'nudge_emails_create',
        description: 'Add an email to a stage of a Nudge campaign. Runs of that stage already in progress get the email too, unless it would already be past due (RunsUpdated). Needs the Nudge permission.',
        inputSchema: {
            campaign_id: z.number().int().positive().describe('Campaign ID'),
            stage: z.union([z.literal(1), z.literal(2)]).describe('1 (sent, not opened) or 2 (opened, not signed)'),
            content: z.string().describe('Text of the email, without HTML. Supports merge tags, {{link_to_document}} adds the personal link of the contact. Max 1850 characters, as the email is opened from a mailto link'),
            subject: z.string().optional().describe('Subject line, up to 191 characters. Supports merge tags (default: "No Subject")'),
            name: z.string().optional().describe('Name of the email in the to-do list, up to 191 characters (default: "Email" and its position)'),
            delay: z.number().int().min(1).max(99).optional().describe('Time after the start of the stage when the email is due; send it with delay_unit, or neither (default: one unit after the previous email, 1 hour for the first)'),
            delay_unit: z.enum(['hours', 'days', 'weeks', 'months']).optional().describe('Unit of delay, sent together with delay; a month is 30 days'),
        },
        handler: ({ campaign_id, stage, content, subject, name, delay, delay_unit }) =>
            nudge.createEmail({ campaignId: campaign_id, stage, content, subject, name, delay, delayUnit: delay_unit }),
    },
    {
        name: 'nudge_emails_edit',
        description: 'Change the name, subject, content or delay of a Nudge campaign email; send only what changes. A new delay moves the due date of the emails still waiting in runs in progress, unless it was changed for that contact (ActionsRescheduled). Needs the Nudge permission.',
        inputSchema: {
            id: z.number().int().positive().describe('Email ID, as returned by nudge_campaigns_get'),
            name: z.string().optional().describe('New name, up to 191 characters; it cannot be empty'),
            subject: z.string().optional().describe('New subject line, up to 191 characters. Supports merge tags; empty, it becomes "No Subject"'),
            content: z.string().optional().describe('New text of the email, without HTML. Supports merge tags. Max 1850 characters'),
            delay: z.number().int().min(1).max(99).optional().describe('New time after the start of the stage when the email is due; send it with delay_unit, the two go together'),
            delay_unit: z.enum(['hours', 'days', 'weeks', 'months']).optional().describe('Unit of delay, sent together with delay; a month is 30 days'),
        },
        handler: ({ id, name, subject, content, delay, delay_unit }) =>
            nudge.editEmail({ id, name, subject, content, delay, delayUnit: delay_unit }),
    },
    {
        name: 'nudge_emails_delete',
        description: 'Delete a Nudge campaign email. Its emails still waiting in runs in progress are removed (ActionsRemoved); the runs go on, so a contact who opens the document still moves to stage 2. Needs the Nudge permission. Confirm with the user before deleting.',
        inputSchema: { id: z.number().int().positive().describe('Email ID, as returned by nudge_campaigns_get') },
        handler: ({ id }) => nudge.deleteEmail({ id }),
    },
    {
        name: 'documents_nudge_assign',
        description: 'Assign a Nudge campaign to a document, replacing the one it has. On a document already sent, the runs of the old campaign end and the new campaign starts for every contact: at stage 2 when the document was opened, at stage 1 otherwise (Stage, RunsStarted). On a document not sent yet, the campaign starts when it is sent.',
        inputSchema: {
            id: z.number().int().positive().describe('Document ID'),
            campaign_id: z.number().int().positive().describe('Campaign ID'),
        },
        handler: ({ id, campaign_id }) => nudge.assignDocument({ id, campaignId: campaign_id }),
    },
    {
        name: 'documents_nudge_unassign',
        description: 'Remove the Nudge campaign from a document. Its runs end, so no more follow-up emails come up for it (RunsArchived). Confirm with the user first when the document was already sent.',
        inputSchema: { id: z.number().int().positive().describe('Document ID') },
        handler: ({ id }) => nudge.unassignDocument({ id }),
    },
    {
        name: 'nudge_campaigns_assign_documents',
        description: 'Assign a Nudge campaign to several documents at once, as documents_nudge_assign does for each one. Returns the documents assigned, with the stage started on the ones already sent, and the ones skipped with the reason (not found, or already on this campaign).',
        inputSchema: {
            id: z.number().int().positive().describe('Campaign ID'),
            document_ids: z.array(z.number().int().positive()).min(1).max(100).describe('Document IDs, up to 100'),
        },
        handler: ({ id, document_ids }) => nudge.assignDocuments({ id, documentIds: document_ids }),
    },
    {
        name: 'templates_nudge_assign',
        description: 'Assign a Nudge campaign to a template: documents created from it get the campaign. Documents already created keep theirs.',
        inputSchema: {
            id: z.number().int().positive().describe('Template ID'),
            campaign_id: z.number().int().positive().describe('Campaign ID'),
        },
        handler: ({ id, campaign_id }) => nudge.assignTemplate({ id, campaignId: campaign_id }),
    },
    {
        name: 'templates_nudge_unassign',
        description: 'Remove the Nudge campaign from a template. Documents already created from it keep theirs.',
        inputSchema: { id: z.number().int().positive().describe('Template ID') },
        handler: ({ id }) => nudge.unassignTemplate({ id }),
    },
    {
        name: 'nudge_actions_mark_sent',
        description: 'Mark a Nudge email as sent, after the user sent it from their own email (Nudge never sends emails; get the email ready to send with nudge_actions_get). Only an email waiting to be sent can be marked. When it was the last one of the run, the run ends (RunEnded). Do not mark an email as sent unless the user says they sent it.',
        inputSchema: { id: z.number().int().positive().describe('To-do (action) ID, from nudge_actions_list') },
        handler: ({ id }) => nudge.markSent({ id }),
    },
    {
        name: 'nudge_actions_skip',
        description: 'Skip a Nudge email waiting to be sent: it will not come up again. When it was the last one of the run, the run ends (RunEnded).',
        inputSchema: { id: z.number().int().positive().describe('To-do (action) ID, from nudge_actions_list') },
        handler: ({ id }) => nudge.skip({ id }),
    },
    {
        name: 'nudge_actions_edit',
        description: 'Change a Nudge email waiting to be sent, for this contact only: its name in the to-do list, subject, content, or when it is due. Send only what changes. With update_original, the subject and content change in the campaign email instead, for every contact (needs the Nudge permission). Returns the email ready to send.',
        inputSchema: {
            id: z.number().int().positive().describe('To-do (action) ID, from nudge_actions_list'),
            title: z.string().optional().describe('New name in the to-do list, up to 191 characters'),
            subject: z.string().optional().describe('New subject line, up to 191 characters. Supports merge tags'),
            content: z.string().optional().describe('New text of the email, without HTML. Supports merge tags. Max 1850 characters'),
            delay: z.number().int().min(1).max(99).optional().describe('New time after the start of the stage when the email is due; send it with delay_unit, the two go together'),
            delay_unit: z.enum(['hours', 'days', 'weeks', 'months']).optional().describe('Unit of delay, sent together with delay; a month is 30 days'),
            update_original: z.boolean().optional().describe('Save subject and content to the campaign email instead of this contact only (default: false)'),
        },
        handler: ({ id, title, subject, content, delay, delay_unit, update_original }) =>
            nudge.editAction({ id, title, subject, content, delay, delayUnit: delay_unit, updateOriginal: update_original }),
    },
    {
        name: 'nudge_runs_stop',
        description: 'Stop a Nudge run: no more follow-up emails come up for this contact and stage (ActionsStopped). It can be resumed with nudge_runs_resume. Confirm with the user before stopping.',
        inputSchema: { id: z.number().int().positive().describe('Run ID (RunID in nudge_actions_list, or a run of documents_nudge_get)') },
        handler: ({ id }) => nudge.stopRun({ id }),
    },
    {
        name: 'nudge_runs_resume',
        description: 'Resume a Nudge run stopped with nudge_runs_stop. Its emails wait again (ActionsResumed), but the ones now past due are skipped for good (ActionsSkipped), and the run ends again when nothing is left to send (RunEnded). Confirm with the user before resuming a run stopped for a while.',
        inputSchema: { id: z.number().int().positive().describe('Run ID') },
        handler: ({ id }) => nudge.resumeRun({ id }),
    },
    {
        name: 'api_limits',
        description:
            'Report the maximum size allowed for the values sent when creating or updating data. ' +
            'The limit varies by account, so call this before writing long content — merge tag values, ' +
            'cover headlines, contact lists, pricing items — to check the budget you actually have. ' +
            'With scope per_value every single value is capped (in characters), field_max_length lists the fields ' +
            'allowed more, list_max_items the max entries of the lists per request and request_max_length the max ' +
            'bytes of a request; with scope per_parameter every parameter is capped as a whole, in UTF-8 bytes.',
        inputSchema: {},
        handler: () => getLimits(),
    },
];

// Tools of the endpoints switched off in the API (API_DISABLED_ENDPOINTS in the
// API repo .env): kept here so they can be released one at a time by removing
// them from this list. The full documents_populate and documents_send tools
// will replace the single block and links tools once fully unlocked.
export const DISABLED_TOOLS = [
    'documents_populate',
    'documents_send',
    'documents_block_content',
    'documents_block_image',
    'documents_block_video',
    'documents_block_acceptance',
];

// Every tool is either read-only or a write tool, and has to be listed here: a
// tool nobody classified would otherwise be presented to the AI client with the
// wrong promise, so buildTools() refuses it. A write tool is destructive when it
// can overwrite or remove what is already there, not when it only adds. None of
// them reaches outside the Better Proposals API.
const READ_TOOLS = new Set([
    'documents_list', 'documents_list_new', 'documents_list_opened', 'documents_list_sent',
    'documents_list_signed', 'documents_list_paid', 'documents_get', 'documents_count',
    'settings_get', 'settings_brand', 'settings_merge_tags',
    'currencies_list', 'currencies_get',
    'companies_list', 'companies_get',
    'document_types_list',
    'templates_list', 'templates_get',
    'library_list', 'library_get',
    'nudge_status', 'nudge_merge_tags', 'nudge_premade_list', 'nudge_campaigns_list', 'nudge_campaigns_get',
    'documents_nudge_get', 'nudge_actions_list', 'nudge_actions_get', 'nudge_stats',
    'api_limits',
]);

const WRITE_TOOLS = {
    companies_create: { destructive: false },
    document_types_create: { destructive: false },
    documents_create: { destructive: false },
    documents_create_cover: { destructive: false },
    documents_edit: { destructive: true },
    documents_edit_cover: { destructive: true },
    documents_block_pricing: { destructive: true },
    documents_block_library: { destructive: false },
    documents_section_library: { destructive: false },
    documents_pricing_table_library: { destructive: false },
    documents_links: { destructive: true },
    nudge_preferences_edit: { destructive: true },
    nudge_campaigns_create: { destructive: false },
    nudge_campaigns_edit: { destructive: true },
    nudge_campaigns_duplicate: { destructive: false },
    nudge_campaigns_delete: { destructive: true },
    nudge_campaigns_add_premade: { destructive: false },
    nudge_emails_create: { destructive: false },
    nudge_emails_edit: { destructive: true },
    nudge_emails_delete: { destructive: true },
    documents_nudge_assign: { destructive: true },
    documents_nudge_unassign: { destructive: true },
    nudge_campaigns_assign_documents: { destructive: true },
    templates_nudge_assign: { destructive: true },
    templates_nudge_unassign: { destructive: true },
    nudge_actions_mark_sent: { destructive: true },
    nudge_actions_skip: { destructive: true },
    nudge_actions_edit: { destructive: true },
    nudge_runs_stop: { destructive: true },
    nudge_runs_resume: { destructive: true },
};

export function annotationsFor(name) {
    if (READ_TOOLS.has(name)) return { readOnlyHint: true, openWorldHint: false };

    const write = WRITE_TOOLS[name];
    if (!write) throw new Error(`Tool ${name} is not classified: add it to READ_TOOLS or WRITE_TOOLS in tools.js.`);

    return { readOnlyHint: false, destructiveHint: write.destructive, idempotentHint: false, openWorldHint: false };
}

/**
 * The tools of the Better Proposals API.
 *
 * @param {{limitNotes?: {value?: string, json?: string}, disabled?: string[]}} [options]
 *   limitNotes: the notes about the size limits appended to the descriptions of
 *   the write tools. Without them the notes describe the standard limit; the
 *   stdio server passes the ones of the account that is logged in.
 *   disabled: names of tools to leave out (the hosted server's MCP_DISABLED_TOOLS);
 *   a name that is not a tool throws, so a typo cannot silently leave one on.
 */
export function buildTools({ limitNotes = {}, disabled = [] } = {}) {
    const notes = {
        LIMIT_NOTE: limitNotes.value ?? valueLimitNote(),
        JSON_LIMIT_NOTE: limitNotes.json ?? jsonLimitNote(),
    };

    const definitions = toolDefinitions(notes).filter((tool) => !DISABLED_TOOLS.includes(tool.name));
    const unknown = disabled.filter((name) => !definitions.some((tool) => tool.name === name));
    if (unknown.length) throw new Error(`Unknown tool name(s) to disable: ${unknown.join(', ')}.`);

    return definitions
        .filter((tool) => !disabled.includes(tool.name))
        .map((tool) => ({ ...tool, annotations: annotationsFor(tool.name) }));
}
