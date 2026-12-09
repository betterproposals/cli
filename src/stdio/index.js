#!/usr/bin/env bun
import { Command } from 'commander';
import { login, logout } from './auth.js';
import { companies, currencies, documents, documentTypes, library, nudge, settings, templates } from '../core/api.js';
import { install, uninstall, TARGETS } from './mcp-install.js';
import { runAgent } from './ai.js';
import { ask } from './ask.js';
import { update, notifyUpdate, refreshUpdateCache } from './update.js';
import { configureStdioContext } from './bootstrap.js';
import pkg from '../../package.json';

configureStdioContext();

const program = new Command();

// An action that prints what the API answered, or the error with exit code 1
const printResult = (call) => async (...args) => {
    try {
        console.log(JSON.stringify(await call(...args), null, 2));
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
};

// An optional whole number from the command line. Anything else is refused,
// as an empty value would go as 0, which means "none" for some options.
const toNumber = (value, option) => {
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(String(value).trim()) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`${option} must be a whole number, got "${value}".`);
    }
    return Number(value);
};

// Whole numbers given as separate arguments, or separated by commas
const toIds = (values, name) => values.flatMap((value) => value.split(','))
    .filter((value) => value.trim() !== '')
    .map((value) => toNumber(value, name));

// A team ID, or "none" for the users without a team
const toTeam = (value) => (value !== undefined && value.trim().toLowerCase() === 'none' ? 'none' : toNumber(value, '--team'));

program
    .name('betterproposals')
    .description('Official CLI for Better Proposals')
    .version(pkg.version);

// After any command runs, nudge the user if a newer version is available.
// Skipped for `update` (redundant) and the hidden refresh command (recursion).
program.hook('postAction', (_thisCmd, actionCmd) => {
    const name = actionCmd.name();
    if (name === 'update' || name === '__refresh-update-cache') return;
    notifyUpdate();
});

// Hidden: spawned detached by notifyUpdate() to refresh the version-check cache.
program
    .command('__refresh-update-cache', { hidden: true })
    .action(async () => {
        try {
            await refreshUpdateCache();
        } catch {
            /* silent */
        }
    });

program
    .command('login')
    .description('Authenticate the CLI with your Better Proposals account')
    .action(async () => {
        try {
            await login();
        } catch (err) {
            console.error('Login failed:', err.message);
            process.exit(1);
        }
    });

program
    .command('logout')
    .description('Log out and remove stored credentials')
    .action(async () => {
        try {
            await logout();
        } catch (err) {
            console.error('Logout failed:', err.message);
            process.exit(1);
        }
    });

program
    .command('update')
    .description('Check for a newer version and update the CLI in place')
    .option('--check', 'Only check whether a newer version exists; do not install')
    .option('--force', 'Reinstall the latest version even if already up to date')
    .action(async (opts) => {
        try {
            await update({ check: opts.check, force: opts.force });
        } catch (err) {
            console.error('Update failed:', err.message);
            process.exit(1);
        }
    });

const documentsCmd = program
    .command('documents')
    .description('Manage documents');

documentsCmd
    .command('all')
    .description('List all documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('create-cover')
    .description('Create a document cover')
    .option('--brand-id <id>', 'Brand ID')
    .option('--cover-name <name>', 'Cover name (default: Untitled)')
    .option('--bg-colour <hex>', 'Background colour (default: 111111)')
    .option('--headline <text>', 'Headline text')
    .option('--subheader <text>', 'Subheader text')
    .option('--text-colour <hex>', 'Text colour (default: ffffff)')
    .option('--text-align <align>', 'Text alignment (default: left)')
    .option('--button-style <style>', 'Button style (default: round)')
    .option('--button-text <text>', 'Button text')
    .action(async (opts) => {
        try {
            const data = await documents.createCover({
                brandId: opts.brandId,
                coverName: opts.coverName,
                bgColour: opts.bgColour,
                headline: opts.headline,
                subheader: opts.subheader,
                textColour: opts.textColour,
                textAlign: opts.textAlign,
                buttonStyle: opts.buttonStyle,
                buttonText: opts.buttonText,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('count')
    .description('Get total document count')
    .action(async () => {
        try {
            const data = await documents.count();
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('get <id>')
    .description('Get document details')
    .action(async (id) => {
        try {
            const data = await documents.get(id);
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('paid')
    .description('List paid documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.listPaid({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('signed')
    .description('List signed documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.listSigned({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('sent')
    .description('List sent documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.listSent({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('opened')
    .description('List opened documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.listOpened({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('new')
    .description('List new documents')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('-t, --type <number>', 'Document type filter')
    .action(async (opts) => {
        try {
            const data = await documents.listNew({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type !== undefined ? Number(opts.type) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('create')
    .description('Create a new document')
    .requiredOption('-c, --company <value>', 'Company ID or name (creates new if name not found)')
    .option('--cover <id>', 'Cover ID')
    .option('--template <id>', 'Template ID to copy from')
    .option('--document-type <value>', 'Document type ID or name')
    .option('--brand <id>', 'Brand ID')
    .option('--currency <code>', 'Currency (3-letter code, e.g. USD)')
    .option('--tax <value>', 'Enable tax (takes from default brand if omitted)')
    .option('--tax-label <label>', 'Tax label')
    .option('--tax-amount <amount>', 'Tax amount')
    .option('--contacts <json>', 'Contacts as JSON array, e.g. \'[{"FirstName":"Jane","Email":"jane@example.com"}]\'')
    .option('--merge-tags <json>', 'Merge tags as JSON array, e.g. \'[{"tag":"my_tag","value":"My Value"}]\'')
    .option('--nudge-campaign <id>', 'Nudge campaign, started when the document is sent; 0 for none (default: the campaign of the template)')
    .action(async (opts) => {
        try {
            const data = await documents.create({
                company: opts.company,
                cover: opts.cover,
                template: opts.template,
                documentType: opts.documentType,
                brand: opts.brand,
                currency: opts.currency,
                tax: opts.tax,
                taxLabel: opts.taxLabel,
                taxAmount: opts.taxAmount,
                contacts: opts.contacts,
                mergeTags: opts.mergeTags,
                nudgeCampaignId: toNumber(opts.nudgeCampaign, '--nudge-campaign'),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

// "true"/"false" from the command line to a boolean, sent as 1/0 to the API
const toBool = (value) => ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());

documentsCmd
    .command('edit <id>')
    .description('Edit an existing document, only the provided fields are changed')
    .option('-c, --company <value>', 'Company ID or name (creates new if name not found)')
    .option('--cover <id>', 'Cover ID')
    .option('--document-type <value>', 'Document type ID or name')
    .option('--brand <id>', 'Brand ID')
    .option('--currency <code>', 'Currency (3-letter code, e.g. USD)')
    .option('--tax <value>', 'Enable tax')
    .option('--tax-label <label>', 'Tax label')
    .option('--tax-amount <amount>', 'Tax amount')
    .option('--description <text>', 'Document description')
    .option('--contacts <json>', 'Contacts as JSON array, replaces the existing ones, e.g. \'[{"FirstName":"Jane","Email":"jane@example.com"}]\'')
    .option('--merge-tags <json>', 'Merge tags as JSON array, e.g. \'[{"tag":"my_tag","value":"My Value"}]\'')
    .action(async (id, opts) => {
        try {
            const data = await documents.edit({
                id: Number(id),
                company: opts.company,
                cover: opts.cover,
                documentType: opts.documentType,
                brand: opts.brand,
                currency: opts.currency,
                tax: opts.tax,
                taxLabel: opts.taxLabel,
                taxAmount: opts.taxAmount,
                description: opts.description,
                contacts: opts.contacts,
                mergeTags: opts.mergeTags,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('edit-cover <id>')
    .description('Edit a document cover, only the provided fields are changed')
    .option('--brand-id <id>', 'Brand ID')
    .option('--cover-name <name>', 'Cover name')
    .option('--bg-colour <hex>', 'Background colour')
    .option('--headline <text>', 'Headline text')
    .option('--subheader <text>', 'Subheader text')
    .option('--text-colour <hex>', 'Text colour')
    .option('--text-align <align>', 'Text alignment')
    .option('--button-style <style>', 'Button style')
    .option('--button-text <text>', 'Button text')
    .action(async (id, opts) => {
        try {
            const data = await documents.editCover({
                id: Number(id),
                brandId: opts.brandId,
                coverName: opts.coverName,
                bgColour: opts.bgColour,
                headline: opts.headline,
                subheader: opts.subheader,
                textColour: opts.textColour,
                textAlign: opts.textAlign,
                buttonStyle: opts.buttonStyle,
                buttonText: opts.buttonText,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('pricing <id>')
    .description('Add the pricing block to a document or edit it when the document already has one')
    .option('--section <value>', 'When the block is added: existing section ID or name of a new section')
    .option('--position <number>', 'When the block is added: position of the block in the section, starting from 1')
    .option('--title <text>', 'Title of the pricing block')
    .option('--tables <json>', 'Pricing tables as JSON array, e.g. \'[{"Title":"Services","Items":[{"Label":"Website design","UnitCost":1000,"Quantity":1}]}]\'')
    .action(async (id, opts) => {
        try {
            const data = await documents.pricingBlock({
                id: Number(id),
                section: opts.section !== undefined && /^\d+$/.test(opts.section) ? Number(opts.section) : opts.section,
                position: opts.position !== undefined ? Number(opts.position) : undefined,
                title: opts.title,
                tables: opts.tables,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('links <id>')
    .description('Generate the personal link of every recipient of a document without sending any email')
    .option('--recipients <json>', 'Recipients as JSON array, e.g. \'[{"FirstName":"Jane","Email":"jane@example.com","RequiredToSign":true}]\' (default: the existing contacts)')
    .option('--sign-order <true|false>', 'Recipients must sign in the order they appear (default: the sign order saved on the document)')
    .option('--password <password>', 'Password protection for the document, empty to remove it (default: the password saved on the document)')
    .action(async (id, opts) => {
        try {
            const data = await documents.links({
                id: Number(id),
                recipients: opts.recipients,
                signOrder: opts.signOrder !== undefined ? toBool(opts.signOrder) : undefined,
                password: opts.password,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

// Section ID when numeric, otherwise the name of a new section
const toSection = (value) => (value !== undefined && /^\d+$/.test(value) ? Number(value) : value);

documentsCmd
    .command('library-block <id>')
    .description('Add a block of the Content Library to a document')
    .requiredOption('--library-id <id>', 'ID of the Content Library block (see library all)')
    .requiredOption('--library-type <type>', 'Type of the Content Library block: customblock, text, video or bigphoto')
    .option('--section <value>', 'Existing section ID or name of a new section (default: a new untitled section)')
    .option('--position <number>', 'Position of the block in the section, starting from 1 (default: at the end)')
    .action(async (id, opts) => {
        try {
            const data = await documents.block('library', {
                id: Number(id),
                section: toSection(opts.section),
                position: opts.position !== undefined ? Number(opts.position) : undefined,
                LibraryElementID: Number(opts.libraryId),
                LibraryElementType: opts.libraryType,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('library-section <id>')
    .description('Add a section of the Content Library to a document, after the existing sections')
    .requiredOption('--library-id <id>', 'ID of the Content Library section (see library all --type section)')
    .action(async (id, opts) => {
        try {
            const data = await documents.librarySection({
                id: Number(id),
                librarySectionId: Number(opts.libraryId),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('library-pricing <id>')
    .description('Add a pricing table of the Content Library to the pricing block of a document (the block is added when missing)')
    .requiredOption('--library-id <id>', 'ID of the Content Library pricing table (see library all --type pricing_table)')
    .option('--table-position <number>', 'Position of the table among the tables of the pricing block, starting from 1 (default: after the last table)')
    .option('--section <value>', 'When the pricing block is added: existing section ID or name of a new section')
    .option('--position <number>', 'When the pricing block is added: position of the block in the section, starting from 1')
    .action(async (id, opts) => {
        try {
            const data = await documents.libraryPricingTable({
                id: Number(id),
                libraryPricingTableId: Number(opts.libraryId),
                tablePosition: opts.tablePosition !== undefined ? Number(opts.tablePosition) : undefined,
                section: toSection(opts.section),
                position: opts.position !== undefined ? Number(opts.position) : undefined,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentsCmd
    .command('nudge <id>')
    .description('Get the Nudge campaign of a document and its runs, one per contact and stage, with every email and its status')
    .action(printResult((id) => nudge.getDocument(toNumber(id, 'ID'))));

documentsCmd
    .command('nudge-assign <id> <campaignId>')
    .description('Assign a Nudge campaign to a document; on a document already sent, the campaign starts again for every contact')
    .action(printResult((id, campaignId) => nudge.assignDocument({ id: toNumber(id, 'ID'), campaignId: toNumber(campaignId, 'campaign ID') })));

documentsCmd
    .command('nudge-unassign <id>')
    .description('Remove the Nudge campaign from a document and end its runs')
    .action(printResult((id) => nudge.unassignDocument({ id: toNumber(id, 'ID') })));

const libraryCmd = program
    .command('library')
    .description('Browse the Content Library');

libraryCmd
    .command('all')
    .description('List the Content Library items, newest first')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('--type <type>', 'Only items of this type: customblock, text, video, bigphoto, section or pricing_table')
    .option('--search <text>', 'Only items whose name contains this text')
    .option('--folder <id>', 'Only items in this Content Library folder')
    .option('--prebuilt', 'List the prebuilt blocks and sections of Better Proposals instead of your Content Library')
    .action(async (opts) => {
        try {
            const data = await library.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
                type: opts.type,
                search: opts.search,
                folder: opts.folder !== undefined ? Number(opts.folder) : undefined,
                prebuilt: opts.prebuilt,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

libraryCmd
    .command('get <type> <id>')
    .description('Get a Content Library item with its full content (type: customblock, text, video, bigphoto, section or pricing_table)')
    .action(async (type, id) => {
        try {
            const data = await library.get(type, Number(id));
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

const settingsCmd = program
    .command('settings')
    .description('Manage settings');

settingsCmd
    .command('get')
    .description('Get account settings')
    .action(async () => {
        try {
            const data = await settings.get();
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

settingsCmd
    .command('brands')
    .description('Get brand settings')
    .action(async () => {
        try {
            const data = await settings.brand();
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

settingsCmd
    .command('merge-tags')
    .description('Get custom merge tags')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .action(async (opts) => {
        try {
            const data = await settings.mergeTags({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

const currenciesCmd = program
    .command('currencies')
    .description('Manage currencies');

currenciesCmd
    .command('all')
    .description('List all currencies')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .action(async (opts) => {
        try {
            const data = await currencies.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

currenciesCmd
    .command('get <id>')
    .description('Get currency details')
    .action(async (id) => {
        try {
            const data = await currencies.get(id);
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

const companiesCmd = program
    .command('companies')
    .description('Manage companies');

companiesCmd
    .command('all')
    .description('List all companies')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .action(async (opts) => {
        try {
            const data = await companies.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

companiesCmd
    .command('get <id>')
    .description('Get company details')
    .action(async (id) => {
        try {
            const data = await companies.get(id);
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

companiesCmd
    .command('create')
    .description('Create a new company')
    .requiredOption('-n, --company-name <name>', 'Company name')
    .action(async (opts) => {
        try {
            const data = await companies.create({ companyName: opts.companyName });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

const documentTypesCmd = program
    .command('document-types')
    .description('Manage document types');

documentTypesCmd
    .command('all')
    .description('List all document types')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .action(async (opts) => {
        try {
            const data = await documentTypes.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

documentTypesCmd
    .command('create')
    .description('Create a new document type')
    .requiredOption('--type-name <name>', 'Document type name')
    .option('--type-colour <hex>', 'Colour hex code (default: #01A3EF)')
    .action(async (opts) => {
        try {
            const data = await documentTypes.create({
                typeName: opts.typeName,
                typeColour: opts.typeColour,
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

const templatesCmd = program
    .command('templates')
    .description('Manage templates');

templatesCmd
    .command('get <id>')
    .description('Get template details')
    .action(async (id) => {
        try {
            const data = await templates.get(id);
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

templatesCmd
    .command('all')
    .description('List all templates')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .action(async (opts) => {
        try {
            const data = await templates.list({
                page: Number(opts.page),
                perPage: Number(opts.perPage),
            });
            console.log(JSON.stringify(data, null, 2));
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

templatesCmd
    .command('nudge-assign <id> <campaignId>')
    .description('Assign a Nudge campaign to a template: documents created from it get the campaign')
    .action(printResult((id, campaignId) => nudge.assignTemplate({ id: toNumber(id, 'ID'), campaignId: toNumber(campaignId, 'campaign ID') })));

templatesCmd
    .command('nudge-unassign <id>')
    .description('Remove the Nudge campaign from a template; documents already created keep theirs')
    .action(printResult((id) => nudge.unassignTemplate({ id: toNumber(id, 'ID') })));

const nudgeCmd = program
    .command('nudge')
    .description('Nudge, the follow-up campaigns. Nudge never sends emails: you send them and mark them as sent');

nudgeCmd
    .command('status')
    .description('Whether the account has Nudge, your seat and permission, the seats used and your digest email interval')
    .action(printResult(() => nudge.status()));

nudgeCmd
    .command('merge-tags')
    .description('List the merge tags of Nudge emails')
    .action(printResult(() => nudge.mergeTags()));

nudgeCmd
    .command('premade')
    .description('List the premade email sequences and the stage each one is written for')
    .action(printResult(() => nudge.premade()));

nudgeCmd
    .command('preferences <interval>')
    .description('Set how often you get the Nudge digest email: daily, weekly or never')
    .action(printResult((interval) => nudge.editPreferences({ notifyInterval: interval })));

nudgeCmd
    .command('stats')
    .description('Nudge counts for the account and per campaign: runs, emails, opens after an email and document outcomes')
    .option('--campaign <id>', 'Only this campaign')
    .option('--user <id>', 'Only the documents owned by this user')
    .option('--from <date>', 'Runs started on or after this date, e.g. 2026-01-01 (UTC)')
    .option('--to <date>', 'Runs started on or before this date, e.g. 2026-01-31 (UTC)')
    .action(printResult((opts) => nudge.stats({
        campaignId: toNumber(opts.campaign, '--campaign'),
        userId: toNumber(opts.user, '--user'),
        from: opts.from,
        to: opts.to,
    })));

const campaignsCmd = nudgeCmd
    .command('campaigns')
    .description('Manage Nudge campaigns. Stage 1 is sent, not opened; stage 2 is opened, not signed');

campaignsCmd
    .command('all')
    .description('List the campaigns, newest first')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('--name <text>', 'Only the campaigns whose name contains this text')
    .action(printResult((opts) => nudge.listCampaigns({ page: toNumber(opts.page, '--page'), perPage: toNumber(opts.perPage, '--per-page'), name: opts.name })));

campaignsCmd
    .command('get <id>')
    .description('Get a campaign with the emails of both stages and the templates it is assigned to')
    .action(printResult((id) => nudge.getCampaign(toNumber(id, 'ID'))));

campaignsCmd
    .command('create')
    .description('Create a campaign, with your own emails, premade sequences or empty stages')
    .requiredOption('--name <name>', 'Campaign name')
    .option('--stages <json>', 'Emails as JSON array, e.g. \'[{"Stage":1,"Emails":[{"Subject":"Hi {{first_name}}","Content":"...","Delay":2,"DelayUnit":"days"}]}]\'')
    .option('--premade-stage-1 <id>', 'Fill stage 1 with this premade sequence (see nudge premade)')
    .option('--premade-stage-2 <id>', 'Fill stage 2 with this premade sequence')
    .action(printResult((opts) => nudge.createCampaign({
        name: opts.name,
        stages: opts.stages,
        premadeStage1: toNumber(opts.premadeStage1, '--premade-stage-1'),
        premadeStage2: toNumber(opts.premadeStage2, '--premade-stage-2'),
    })));

campaignsCmd
    .command('edit <id>')
    .description('Rename a campaign')
    .requiredOption('--name <name>', 'New campaign name')
    .action(printResult((id, opts) => nudge.editCampaign({ id: toNumber(id, 'ID'), name: opts.name })));

campaignsCmd
    .command('duplicate <id>')
    .description('Copy a campaign with the emails of both stages')
    .action(printResult((id) => nudge.duplicateCampaign({ id: toNumber(id, 'ID') })));

campaignsCmd
    .command('delete <id>')
    .description('Delete a campaign; runs already in progress keep going')
    .option('--unassign', 'Also remove the campaign from its documents and templates')
    .action(printResult((id, opts) => nudge.deleteCampaign({ id: toNumber(id, 'ID'), unassign: opts.unassign })));

campaignsCmd
    .command('add-premade <id>')
    .description('Fill an empty stage of a campaign with a premade sequence written for that stage')
    .requiredOption('--stage <stage>', '1 or 2')
    .requiredOption('--premade <id>', 'Premade sequence ID (see nudge premade)')
    .action(printResult((id, opts) => nudge.addPremade({ id: toNumber(id, 'ID'), stage: toNumber(opts.stage, '--stage'), premadeId: toNumber(opts.premade, '--premade') })));

campaignsCmd
    .command('assign-documents <id> <documentIds...>')
    .description('Assign a campaign to up to 100 documents at once, the IDs separated by spaces or commas')
    .action(printResult((id, documentIds) => nudge.assignDocuments({ id: toNumber(id, 'ID'), documentIds: toIds(documentIds, 'document ID') })));

const emailsCmd = nudgeCmd
    .command('emails')
    .description('Manage the emails of Nudge campaigns');

emailsCmd
    .command('create <campaignId>')
    .description('Add an email to a stage of a campaign; runs of that stage in progress get it too')
    .requiredOption('--stage <stage>', '1 or 2')
    .requiredOption('--content <text>', 'Text of the email, without HTML, max 1850 characters; {{link_to_document}} adds the personal link')
    .option('--subject <text>', 'Subject line (default: No Subject)')
    .option('--name <name>', 'Name of the email in the to-do list')
    .option('--delay <number>', 'Time after the start of the stage when the email is due, 1 to 99 (default: one unit after the previous email)')
    .option('--delay-unit <unit>', 'hours, days, weeks or months; goes together with --delay')
    .action(printResult((campaignId, opts) => nudge.createEmail({
        campaignId: toNumber(campaignId, 'campaign ID'),
        stage: toNumber(opts.stage, '--stage'),
        content: opts.content,
        subject: opts.subject,
        name: opts.name,
        delay: toNumber(opts.delay, '--delay'),
        delayUnit: opts.delayUnit,
    })));

emailsCmd
    .command('edit <id>')
    .description('Change a campaign email, only the provided fields are changed')
    .option('--name <name>', 'New name')
    .option('--subject <text>', 'New subject line')
    .option('--content <text>', 'New text of the email, without HTML, max 1850 characters')
    .option('--delay <number>', 'New time after the start of the stage when the email is due, 1 to 99')
    .option('--delay-unit <unit>', 'hours, days, weeks or months; goes together with --delay')
    .action(printResult((id, opts) => nudge.editEmail({
        id: toNumber(id, 'ID'),
        name: opts.name,
        subject: opts.subject,
        content: opts.content,
        delay: toNumber(opts.delay, '--delay'),
        delayUnit: opts.delayUnit,
    })));

emailsCmd
    .command('delete <id>')
    .description('Delete a campaign email and its emails still waiting in runs in progress')
    .action(printResult((id) => nudge.deleteEmail({ id: toNumber(id, 'ID') })));

const actionsCmd = nudgeCmd
    .command('actions')
    .description('The Nudge to-do list: the follow-up emails to send');

actionsCmd
    .command('all')
    .description('List the to-dos')
    .option('-p, --page <number>', 'Page number', '1')
    .option('-n, --per-page <number>', 'Results per page', '10')
    .option('--tab <tab>', 'today (default, overdue included), overdue, upcoming or past')
    .option('--user <id>', 'Only the documents owned by this user')
    .option('--team <id>', 'Only the documents of this team, or "none" for the users without a team')
    .option('--document-type <id>', 'Only this document type')
    .option('--campaign <id>', 'Only this campaign')
    .option('--document <id>', 'Only this document')
    .action(printResult((opts) => nudge.listActions({
        page: toNumber(opts.page, '--page'),
        perPage: toNumber(opts.perPage, '--per-page'),
        tab: opts.tab,
        userId: toNumber(opts.user, '--user'),
        teamId: toTeam(opts.team),
        documentTypeId: toNumber(opts.documentType, '--document-type'),
        campaignId: toNumber(opts.campaign, '--campaign'),
        documentId: toNumber(opts.document, '--document'),
    })));

actionsCmd
    .command('get <id>')
    .description('Get a to-do as an email ready to send: recipient, subject and content with the merge tags filled in, and the personal link')
    .action(printResult((id) => nudge.getAction(toNumber(id, 'ID'))));

actionsCmd
    .command('sent <id>')
    .description('Mark an email as sent, after you sent it from your own email')
    .action(printResult((id) => nudge.markSent({ id: toNumber(id, 'ID') })));

actionsCmd
    .command('skip <id>')
    .description('Skip an email waiting to be sent')
    .action(printResult((id) => nudge.skip({ id: toNumber(id, 'ID') })));

actionsCmd
    .command('edit <id>')
    .description('Change an email waiting to be sent, for this contact only; only the provided fields are changed')
    .option('--title <text>', 'New name in the to-do list')
    .option('--subject <text>', 'New subject line')
    .option('--content <text>', 'New text of the email, without HTML, max 1850 characters')
    .option('--delay <number>', 'New time after the start of the stage when the email is due, 1 to 99')
    .option('--delay-unit <unit>', 'hours, days, weeks or months; goes together with --delay')
    .option('--update-original', 'Save the subject and content to the campaign email instead, for every contact')
    .action(printResult((id, opts) => nudge.editAction({
        id: toNumber(id, 'ID'),
        title: opts.title,
        subject: opts.subject,
        content: opts.content,
        delay: toNumber(opts.delay, '--delay'),
        delayUnit: opts.delayUnit,
        updateOriginal: opts.updateOriginal,
    })));

const runsCmd = nudgeCmd
    .command('runs')
    .description('Stop or resume the follow-up of a contact');

runsCmd
    .command('stop <id>')
    .description('Stop a run: no more emails come up for this contact and stage')
    .action(printResult((id) => nudge.stopRun({ id: toNumber(id, 'ID') })));

runsCmd
    .command('resume <id>')
    .description('Resume a stopped run; its emails now past due are skipped')
    .action(printResult((id) => nudge.resumeRun({ id: toNumber(id, 'ID') })));

const mcpCmd = program
    .command('mcp')
    .description('MCP server management');

mcpCmd
    .command('install <target>')
    .description(`Register the MCP server with an agent config. Targets: ${TARGETS.join(', ')}`)
    .action((target) => {
        try {
            install(target);
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

mcpCmd
    .command('uninstall <target>')
    .description(`Remove the MCP server from an agent config. Targets: ${TARGETS.join(', ')}`)
    .action((target) => {
        try {
            uninstall(target);
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

program
    .command('ai <prompt>')
    .description('Send a natural-language prompt to a Llama (Ollama-compatible) endpoint with access to all Better Proposals tools')
    .option('--endpoint <url>', 'Ollama-compatible chat endpoint (env: BETTERPROPOSALS_LLAMA_URL)')
    .option('--openrouter', 'Use the OpenRouter API instead of local Ollama (needs OPENROUTER_API_KEY; default model qwen/qwen3.5-9b)')
    .option('--model <name>', 'Model name to use (env: BETTERPROPOSALS_LLAMA_MODEL)')
    .option('--system <text>', 'Override the default system prompt')
    .option('--max-iterations <n>', 'Maximum tool-calling rounds before giving up', '8')
    .option('--timeout <seconds>', 'Per-request timeout in seconds (env: BETTERPROPOSALS_LLAMA_TIMEOUT)')
    .option('--num-ctx <n>', 'Ollama context window in tokens (env: BETTERPROPOSALS_LLAMA_NUM_CTX)')
    .option('--max-tool-items <n>', 'Max items kept from a tool result `data` array (env: BETTERPROPOSALS_LLAMA_MAX_TOOL_ITEMS)')
    .option('--session <id>', 'Persist conversation history under this ID so multi-turn chat works across invocations (env: BETTERPROPOSALS_LLAMA_SESSION)')
    .option('--json', 'Output a structured JSON object including the tool-call trace')
    .action(async (prompt, opts) => {
        try {
            const result = await runAgent({
                prompt,
                provider: opts.openrouter ? 'openrouter' : undefined,
                endpoint: opts.endpoint,
                model: opts.model,
                system: opts.system,
                maxIterations: Number(opts.maxIterations),
                timeoutMs: opts.timeout ? Number(opts.timeout) * 1000 : undefined,
                numCtx: opts.numCtx ? Number(opts.numCtx) : undefined,
                maxToolResultItems: opts.maxToolItems ? Number(opts.maxToolItems) : undefined,
                sessionId: opts.session,
            });
            if (opts.json) {
                console.log(JSON.stringify(result, null, 2));
            } else {
                console.log(result.response);
            }
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

program
    .command('ask <prompt>')
    .description('Triage a prompt: article match for how-to questions, MCP agent (tiered qwen3.5) for actions on your account data')
    .option('--endpoint <url>', 'Ollama-compatible chat endpoint for translation + embeddings (env: BETTERPROPOSALS_LLAMA_URL)')
    .option('--openrouter', 'Run the whole pipeline on OpenRouter — translation, embeddings, and agent (needs OPENROUTER_API_KEY; no local Ollama required)')
    .option('--translator-in <name>', 'Model used to translate user input → English (env: BETTERPROPOSALS_TRANSLATOR_IN)')
    .option('--translator-out <name>', 'Model used to translate response → user language (env: BETTERPROPOSALS_TRANSLATOR_OUT)')
    .option('--embed-model <name>', 'Model used for triage + article embeddings (env: BETTERPROPOSALS_EMBED_MODEL)')
    .option('--reranker-model <name>', 'Model used to rerank the top-K article candidates on the general path (OpenRouter default: deepseek/deepseek-v4-flash; env: BETTERPROPOSALS_RERANKER_MODEL)')
    .option('--no-reranker', 'Disable the LLM reranker on the general path (falls back to top-1 cosine)')
    .option('--mcp-model <name>', 'Explicit MCP model — overrides the tier-based auto-selection')
    .option('--mcp-tier <tier>', 'Force MCP tier: simple / medium / complex (model per tier depends on provider)')
    .option('--mcp-timeout <seconds>', 'Per-request timeout for the MCP model in seconds')
    .option('--translate-timeout <seconds>', 'Per-request timeout for translation calls in seconds')
    .option('--no-translate', 'Skip the language roundtrip (treat input as English)')
    .option('--force <path>', 'Bypass triage: "general" or "mcp"')
    .option('--triage-only', 'Print the triage decision without running the route')
    .option('--session <id>', 'Persist conversation history (only used on the MCP path)')
    .option('--num-ctx <n>', 'Ollama context window in tokens (MCP path only)')
    .option('--max-iterations <n>', 'Max tool-calling rounds on the MCP path', '8')
    .option('--max-tool-items <n>', 'Max items kept from a tool result `data` array on the MCP path')
    .option('--token <value>', 'Use this Better Proposals API token instead of local credentials (server-side / web-agent use; implies --openrouter)')
    .option('--json', 'Output the structured ask result (path, scores, response, trace) as JSON')
    .action(async (prompt, opts) => {
        try {
            if (opts.token) {
                const { setOverrideToken } = await import('./auth.js');
                setOverrideToken(opts.token);
            }
            const useOpenRouter = opts.openrouter || !!opts.token;
            const result = await ask({
                prompt,
                provider: useOpenRouter ? 'openrouter' : undefined,
                endpoint: opts.endpoint,
                translatorInModel: opts.translatorIn,
                translatorOutModel: opts.translatorOut,
                embedModel: opts.embedModel,
                rerankerModel: opts.rerankerModel,
                noReranker: opts.reranker === false,
                mcpModel: opts.mcpModel,
                mcpTier: opts.mcpTier,
                mcpTimeoutMs: opts.mcpTimeout ? Number(opts.mcpTimeout) * 1000 : undefined,
                translateTimeoutMs: opts.translateTimeout ? Number(opts.translateTimeout) * 1000 : undefined,
                translate: opts.translate,
                force: opts.force,
                triageOnly: opts.triageOnly,
                sessionId: opts.session,
                numCtx: opts.numCtx ? Number(opts.numCtx) : undefined,
                maxIterations: opts.maxIterations ? Number(opts.maxIterations) : undefined,
                maxToolResultItems: opts.maxToolItems ? Number(opts.maxToolItems) : undefined,
            });
            if (opts.json) {
                console.log(JSON.stringify(result, null, 2));
            } else if (opts.triageOnly) {
                console.log(`path: ${result.decision.path}`);
                console.log(`generalScore: ${result.decision.generalScore?.toFixed(4) ?? 'n/a'}  (best anchor: ${result.decision.generalBest ?? 'n/a'})`);
                console.log(`mcpScore:     ${result.decision.mcpScore?.toFixed(4) ?? 'n/a'}  (best anchor: ${result.decision.mcpBest ?? 'n/a'})`);
                console.log(`language: ${result.language} (${result.languageName})`);
                console.log(`englishPrompt: ${result.englishPrompt}`);
            } else {
                console.log(result.response);
            }
        } catch (err) {
            console.error(err.message);
            process.exit(1);
        }
    });

await program.parseAsync(process.argv);