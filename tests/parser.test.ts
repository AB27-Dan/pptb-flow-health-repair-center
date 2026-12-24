import { describe, expect, it, test } from 'vitest';
import { isAlwaysFalse, parseDefinition } from '../src/core/parser';

const dataverseFlow = {
    properties: {
        connectionReferences: {
            shared_commondataserviceforapps: { connection: { connectionReferenceLogicalName: 'new_dataverse' }, api: { name: 'shared_commondataserviceforapps' } },
        },
        definition: {
            triggers: {
                When_a_row_is_added: {
                    inputs: {
                        host: { apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
                        parameters: {
                            'subscriptionRequest/message': 1,
                            'subscriptionRequest/entityname': 'annotation',
                            'subscriptionRequest/scope': '4',
                            'subscriptionRequest/filterexpression': 'isdocument eq true',
                        },
                    },
                    conditions: [{ expression: "@equals(triggerOutputs()?['body/isdocument'], true)" }],
                },
            },
        },
    },
};
const parse = (references: unknown, definition?: unknown) => parseDefinition(JSON.stringify({ properties: { connectionReferences: references, definition } }));

describe('flow definitions', () => {
    it('reads the connection reference and the Dataverse trigger', () => {
        const result = parseDefinition(JSON.stringify(dataverseFlow));
        expect(result.error).toBeNull();
        expect(result.references).toMatchObject([{ kind: 'ConnectionReference', connectionReferenceLogicalName: 'new_dataverse', apiName: 'shared_commondataserviceforapps' }]);
        expect(result.trigger).toMatchObject({ tableName: 'annotation', message: 1, scope: 4, filterExpression: 'isdocument eq true' });
        expect(result.triggerConditions).toHaveLength(1);
    });
    it('recognises embedded and unknown connections', () => {
        const result = parse({ shared_sql: { connection: { name: 'shared-sql-1' } }, shared_x: {} });
        expect(result.references.map((r) => r.kind)).toEqual(['EmbeddedConnection', 'Unknown']);
    });
    it('derives the connector from the key when it is absent', () => {
        expect(parse({ shared_office365_1: { connection: { connectionReferenceLogicalName: 'a' } } }).references[0].apiName).toBe('shared_office365');
    });
    it('ignores values that are not text', () => {
        expect(parse({ shared_x: { connection: { connectionReferenceLogicalName: 5 }, api: { name: {} } } }).references[0]).toMatchObject({ kind: 'Unknown', apiName: 'shared_x' });
    });
    it('accepts a flow without connectors and keeps its trigger conditions', () => {
        const result = parseDefinition(JSON.stringify({ properties: { definition: { triggers: { Recurrence: { type: 'Recurrence', conditions: [{ expression: '@false' }] } } } } }));
        expect(result).toMatchObject({ error: null, references: [], trigger: null, triggerConditions: ['@false'] });
    });
    it('finds child flows in nested scopes, once each', () => {
        const child = { type: 'Workflow', inputs: { host: { workflowReferenceName: '11111111-2222-3333-4444-555555555555' } } };
        const result = parse({}, { actions: { Scope: { actions: { If: { else: { actions: { Run: child } } } } }, Again: child } });
        expect(result.childFlowIds).toEqual(['11111111-2222-3333-4444-555555555555']);
    });
    test.each([[null], [''], ['   '], ['{ not json'], ['[]'], ['{ "properties": { "connectionReferences": [] } }']])('reports an unreadable definition instead of throwing: %s', (text) => {
        expect(parseDefinition(text).error).toBeTruthy();
    });
});

test.each([
    ['@false', true],
    [' @equals(1, 2) ', true],
    ['@equals(true,false)', true],
    ['@not(true)', true],
    ["@equals(triggerOutputs()?['body/statuscode'], 2)", false],
    ['@true', false],
    ['', false],
])('constant false condition %s -> %s', (expression, expected) => expect(isAlwaysFalse(expression)).toBe(expected));
