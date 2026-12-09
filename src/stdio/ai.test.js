import { describe, expect, test } from 'bun:test';
import { coerceArgs, reduceToolResult, toolToOllamaSpec } from './ai.js';
import { TOOLS, TOOLS_BY_NAME } from './tools.js';

const parametersOf = (name) => toolToOllamaSpec(TOOLS_BY_NAME[name]).function.parameters;

describe('tool specs of the local AI', () => {
    test('describe numbers with their bounds', () => {
        const { properties, required } = parametersOf('nudge_emails_create');
        expect(properties.campaign_id).toMatchObject({ type: 'integer', exclusiveMinimum: 0 });
        expect(properties.delay).toMatchObject({ type: 'integer', minimum: 1, maximum: 99 });
        expect(required).toEqual(['campaign_id', 'stage', 'content']);
    });

    test('describe a union of literals as one enum, and enums and booleans with their type', () => {
        expect(parametersOf('nudge_emails_create').properties.stage).toMatchObject({ type: 'integer', enum: [1, 2] });
        expect(parametersOf('nudge_emails_create').properties.delay_unit).toMatchObject({ type: 'string', enum: ['hours', 'days', 'weeks', 'months'] });
        expect(parametersOf('nudge_campaigns_delete').properties.unassign).toMatchObject({ type: 'boolean' });
    });

    test('describe a mixed union with anyOf', () => {
        expect(parametersOf('nudge_actions_list').properties.team_id.type).toBeUndefined();
        expect(parametersOf('nudge_actions_list').properties.team_id.anyOf).toEqual([
            { type: 'integer', exclusiveMinimum: 0 },
            { type: 'string', enum: ['none'] },
        ]);
    });

    test('describe arrays with their items and size', () => {
        expect(parametersOf('nudge_campaigns_assign_documents').properties.document_ids).toMatchObject({
            type: 'array',
            items: { type: 'integer', exclusiveMinimum: 0 },
            minItems: 1,
            maxItems: 100,
        });
    });

    test('keep string checks, descriptions and defaults', () => {
        const { properties } = parametersOf('nudge_stats');
        expect(properties.from).toMatchObject({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
        expect(parametersOf('documents_create').properties.currency).toMatchObject({ type: 'string', minLength: 3, maxLength: 3 });
        expect(parametersOf('documents_list').properties.page.default).toBe(1);
        expect(parametersOf('documents_get').properties.id.description).toBe('Document ID');
    });

    test('describe every tool without falling back to a string for a type it knows', () => {
        for (const tool of TOOLS) {
            for (const [key, field] of Object.entries(tool.inputSchema)) {
                const spec = toolToOllamaSpec(tool).function.parameters.properties[key];
                let inner = field;
                while (['ZodOptional', 'ZodDefault'].includes(inner._def.typeName)) inner = inner._def.innerType;
                // Only strings and enums are strings, an unknown type would be one without an enum
                const fallback = inner._def.typeName !== 'ZodString' && spec.type === 'string' && !spec.enum && !spec.anyOf;
                expect(`${tool.name}.${key} falls back to a string: ${fallback}`).toBe(`${tool.name}.${key} falls back to a string: false`);
            }
        }
    });
});

describe('arguments of the local AI', () => {
    test('quoted numbers, lists and flags get the type the tool asks for', () => {
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_assign_documents, { id: '351', document_ids: '[2849, 2852]' }))
            .toEqual({ id: 351, document_ids: [2849, 2852] });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_assign_documents, { id: 1, document_ids: ['2849', '2852'] }))
            .toEqual({ id: 1, document_ids: [2849, 2852] });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_assign_documents, { id: 1, document_ids: '["2849"]' }))
            .toEqual({ id: 1, document_ids: [2849] });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_emails_create, { campaign_id: 1, stage: '2', content: '123', delay: ' 4 ' }))
            .toEqual({ campaign_id: 1, stage: 2, content: '123', delay: 4 });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_delete, { id: 5, unassign: 'true' })).toEqual({ id: 5, unassign: true });
    });

    test('numbers for a text and 1 or 0 for a flag are turned around too', () => {
        expect(coerceArgs(TOOLS_BY_NAME.documents_create, { company: 42 })).toEqual({ company: '42' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_emails_create, { campaign_id: 3, stage: 1, content: 123 }))
            .toEqual({ campaign_id: 3, stage: 1, content: '123' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_edit, { id: 1, update_original: '0' })).toEqual({ id: 1, update_original: false });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_delete, { id: 1, unassign: '1' })).toEqual({ id: 1, unassign: true });
        // A number for an enum of words stays a number, for zod to refuse
        expect(coerceArgs(TOOLS_BY_NAME.nudge_preferences_edit, { notify_interval: 7 })).toEqual({ notify_interval: 7 });
    });

    test('a value that fits a string option stays a string', () => {
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_list, { team_id: 'none' })).toEqual({ team_id: 'none' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_list, { team_id: '7' })).toEqual({ team_id: 7 });
        expect(coerceArgs(TOOLS_BY_NAME.documents_create, { company: '42' })).toEqual({ company: '42' });
    });

    test('flags as the numbers 1 and 0, and JSON parameters sent as the list itself', () => {
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_delete, { id: 5, unassign: 1 })).toEqual({ id: 5, unassign: true });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_create, { name: 'X', stages: [{ Stage: 1, Emails: [] }] }))
            .toEqual({ name: 'X', stages: '[{"Stage":1,"Emails":[]}]' });
    });

    test('only plain decimal numbers become numbers', () => {
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_mark_sent, { id: '0x1A' })).toEqual({ id: '0x1A' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_mark_sent, { id: '1e3' })).toEqual({ id: '1e3' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_actions_mark_sent, { id: '2.5' })).toEqual({ id: '2.5' });
    });

    test('anything else is left for zod to refuse', () => {
        expect(coerceArgs(TOOLS_BY_NAME.documents_get, { id: 'abc', extra: '1' })).toEqual({ id: 'abc', extra: '1' });
        expect(coerceArgs(TOOLS_BY_NAME.nudge_campaigns_assign_documents, { id: 1, document_ids: '[2849,' })).toEqual({ id: 1, document_ids: '[2849,' });
    });
});

describe('tool results of the local AI', () => {
    const page = (count) => JSON.stringify({ status: 'success', data: Array.from({ length: count }, (_, i) => ({ ID: i + 1 })) });
    const noteOf = (tool, count, args) => JSON.parse(reduceToolResult(tool, page(count), '/tmp/raw.json', 25, args))._note;

    test('a full page of to-dos asks for the next page', () => {
        expect(noteOf('nudge_actions_list', 10, {})).toContain('call the tool again with page=2');
        expect(noteOf('nudge_actions_list', 3, { page: '2', per_page: '3' })).toContain('page=3');
        expect(noteOf('nudge_actions_list', 4, { per_page: 10 })).not.toContain('call the tool again');
    });

    test('to-dos cut to fit are not called older, as the list is in due date order', () => {
        const note = noteOf('nudge_actions_list', 40, { per_page: 40 });
        expect(note).toContain('per_page=25 from page 1');
        expect(note).not.toContain('OLDER');
    });

    test('the past tab is latest first, so it keeps the newest-first note', () => {
        expect(noteOf('nudge_actions_list', 10, { tab: 'past' })).not.toContain('call the tool again');
        expect(noteOf('nudge_actions_list', 40, { tab: 'Past', per_page: 40 })).toContain('STRICTLY OLDER');
    });

    test('the other lists keep the newest-first note', () => {
        expect(noteOf('documents_list_sent', 40, { per_page: 40 })).toContain('STRICTLY OLDER');
        expect(noteOf('documents_list_sent', 10, {})).not.toContain('call the tool again');
    });
});
