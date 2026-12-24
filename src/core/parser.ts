import { toGuid, type DataverseTrigger, type FlowReferenceUsage } from './models';

export interface ParsedDefinition {
    error: string | null;
    references: FlowReferenceUsage[];
    childFlowIds: string[];
    trigger: DataverseTrigger | null;
    triggerConditions: string[];
}

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const asString = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const asInt = (v: unknown): number | null => {
    if (typeof v === 'number' && Number.isInteger(v)) return v;
    return typeof v === 'string' && /^\s*-?\d+\s*$/.test(v) ? parseInt(v, 10) : null;
};
const get = (root: unknown, ...path: string[]): unknown => path.reduce<unknown>((node, key) => asObject(node)?.[key], root);

const failed = (error: string): ParsedDefinition => ({ error, references: [], childFlowIds: [], trigger: null, triggerConditions: [] });

/** Reads connectors, child flows and triggers from workflow.clientdata. Never throws. */
export function parseDefinition(clientData: string | null | undefined): ParsedDefinition {
    if (!clientData || clientData.trim() === '') {
        return failed('The flow definition (clientdata) is empty or could not be read.');
    }
    let root: Json | null;
    try {
        root = asObject(JSON.parse(clientData));
    } catch (e) {
        return failed('The flow definition is not valid JSON: ' + (e as Error).message);
    }
    if (!root) return failed('The flow definition has an unexpected format.');

    const properties = asObject(root.properties) ?? root;
    const triggers = asObject(get(properties, 'definition', 'triggers'));
    const result: ParsedDefinition = {
        error: null,
        references: [],
        childFlowIds: findChildFlows(properties.definition),
        trigger: findDataverseTrigger(triggers),
        triggerConditions: findTriggerConditions(triggers),
    };

    // A flow that only uses built-in actions (Recurrence, HTTP, Compose) has no connector entries.
    const raw = properties.connectionReferences;
    if (raw === undefined || raw === null) return result;
    const references = asObject(raw);
    if (!references) return failed('properties.connectionReferences has an unexpected format.');

    for (const [key, value] of Object.entries(references)) {
        const entry = asObject(value);
        if (!entry) continue;
        const reference = asString(get(entry, 'connection', 'connectionReferenceLogicalName')) ?? asString(entry.connectionReferenceLogicalName);
        const embedded = asString(get(entry, 'connection', 'name')) ?? asString(entry.connectionName);
        result.references.push({
            definitionKey: key,
            apiName: asString(get(entry, 'api', 'name')) ?? asString(entry.apiName) ?? (key.trim().replace(/_\d+$/, '') || null),
            kind: reference ? 'ConnectionReference' : embedded ? 'EmbeddedConnection' : 'Unknown',
            connectionReferenceLogicalName: reference?.trim() ?? null,
            embeddedConnectionName: reference ? null : (embedded?.trim() ?? null),
        });
    }
    return result;
}

function findDataverseTrigger(triggers: Json | null): DataverseTrigger | null {
    for (const [name, value] of Object.entries(triggers ?? {})) {
        const parameters = asObject(get(value, 'inputs', 'parameters'));
        const table = asString(parameters?.['subscriptionRequest/entityname']);
        if (!parameters || !table) continue;
        const api = (asString(get(value, 'inputs', 'host', 'apiId')) ?? asString(get(value, 'inputs', 'host', 'connectionName')) ?? '').toLowerCase();
        if (api && !api.includes('commondataserviceforapps')) continue;
        return {
            triggerName: name,
            tableName: table.trim(),
            message: asInt(parameters['subscriptionRequest/message']),
            scope: asInt(parameters['subscriptionRequest/scope']),
            filteringAttributes: asString(parameters['subscriptionRequest/filteringattributes']),
            filterExpression: asString(parameters['subscriptionRequest/filterexpression']),
        };
    }
    return null;
}

function findTriggerConditions(triggers: Json | null): string[] {
    const found: string[] = [];
    for (const trigger of Object.values(triggers ?? {})) {
        const conditions = asObject(trigger)?.conditions;
        if (!Array.isArray(conditions)) continue;
        for (const condition of conditions) {
            const expression = asString(asObject(condition)?.expression);
            if (expression) found.push(expression.trim());
        }
    }
    return found;
}

/** "Run a Child Flow" actions, at any depth (conditions, scopes, loops). */
function findChildFlows(definition: unknown): string[] {
    const found = new Set<string>();
    const pending: unknown[] = [definition];
    while (pending.length > 0) {
        const node = pending.pop();
        if (node === null || typeof node !== 'object') continue;
        const obj = asObject(node);
        if (obj && asString(obj.type)?.toLowerCase() === 'workflow') {
            const id = toGuid(get(obj, 'inputs', 'host', 'workflowReferenceName'));
            if (id) found.add(id);
        }
        pending.push(...Object.values(node));
    }
    return [...found];
}

const ALWAYS_FALSE = /^@\s*(false|equals\(\s*(1\s*,\s*2|2\s*,\s*1|true\s*,\s*false|false\s*,\s*true)\s*\)|not\(\s*true\s*\))$/i;

/** Recognises only constant expressions people use to switch a trigger off; anything else is left alone. */
export const isAlwaysFalse = (expression: string): boolean => ALWAYS_FALSE.test(expression.trim());
