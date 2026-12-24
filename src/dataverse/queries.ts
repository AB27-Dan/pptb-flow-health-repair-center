import { flowIdFromRegistrationName, toGuid, type ConnectionReference, type Flow, type FlowState, type OwnerFacts, type RunRecord, type Solution, type TriggerRegistration } from '../core/models';
import type { RowCount } from '../core/silent';
import { batches, bool, date, fetchAll, formatted, inCondition, lookupType, num, str, throwIfCancelled, xml, type ReadOnlyHost, type Row } from './client';

const SYSTEM_SOLUTIONS = new Set(['default', 'active', 'basic']);
const COMPONENT_TYPE_WORKFLOW = 29;
/** Ids per query: keeps the request URL well below the platform's limit. */
const ID_BATCH = 100;
const DEFINITION_BATCH = 50;

const attributes = (...names: string[]): string => names.map((n) => `<attribute name='${n}' />`).join('');

export const FLOW_STATES: Record<number, FlowState> = { 0: 'Off', 1: 'On', 2: 'Suspended' };

export async function getSolutions(host: ReadOnlyHost, signal: AbortSignal): Promise<Solution[]> {
    const { rows } = await fetchAll(
        host,
        `<entity name='solution'>${attributes('solutionid', 'uniquename', 'friendlyname', 'version', 'ismanaged')}` +
            `<filter><condition attribute='isvisible' operator='eq' value='1' /></filter><order attribute='friendlyname' /></entity>`,
        { signal },
    );
    return rows
        .map((r) => ({
            id: toGuid(r.solutionid) ?? '',
            uniqueName: str(r, 'uniquename') ?? '',
            friendlyName: str(r, 'friendlyname') ?? str(r, 'uniquename') ?? '',
            version: str(r, 'version') ?? '',
            isManaged: bool(r, 'ismanaged') ?? false,
        }))
        .filter((s) => s.id && !SYSTEM_SOLUTIONS.has(s.uniqueName.toLowerCase()));
}

export function ownerFacts(row: Row, prefix: string, ownerId: string | null, ownerName: string | null): OwnerFacts {
    return {
        ownerId,
        ownerName,
        ownerIsDisabled: bool(row, `${prefix}isdisabled`),
        ownerIsLicensed: bool(row, `${prefix}islicensed`),
        ownerAccessMode: num(row, `${prefix}accessmode`),
        ownerIsApplicationUser: toGuid(row[`${prefix}applicationid`]) !== null,
    };
}

/** Cloud flows (category 5, type definition) with owner details; no definitions yet. */
export async function getFlows(host: ReadOnlyHost, solutionId: string | null, signal: AbortSignal, onPage?: (n: number) => void): Promise<Flow[]> {
    const inSolution = solutionId
        ? `<link-entity name='solutioncomponent' from='objectid' to='workflowid' link-type='inner'><filter>` +
          `<condition attribute='solutionid' operator='eq' value='${xml(solutionId)}' />` +
          `<condition attribute='componenttype' operator='eq' value='${COMPONENT_TYPE_WORKFLOW}' /></filter></link-entity>`
        : '';
    const { rows } = await fetchAll(
        host,
        `<entity name='workflow'>${attributes('workflowid', 'name', 'statecode', 'statuscode', 'modifiedon', 'ownerid', 'ismanaged')}` +
            `<filter><condition attribute='category' operator='eq' value='5' /><condition attribute='type' operator='eq' value='1' /></filter>` +
            `<order attribute='name' /><order attribute='workflowid' />` +
            `<link-entity name='systemuser' from='systemuserid' to='owninguser' link-type='outer' alias='owneruser'>` +
            `${attributes('isdisabled', 'islicensed', 'accessmode', 'applicationid')}</link-entity>${inSolution}</entity>`,
        { signal, onPage },
    );
    const byId = new Map<string, Flow>();
    for (const r of rows) {
        const workflowId = toGuid(r.workflowid);
        if (!workflowId || byId.has(workflowId)) continue;
        byId.set(workflowId, {
            workflowId,
            name: str(r, 'name') ?? '(no name)',
            state: FLOW_STATES[num(r, 'statecode') ?? -1] ?? 'Unknown',
            statusCode: num(r, 'statuscode'),
            modifiedOn: date(r, 'modifiedon'),
            isManaged: bool(r, 'ismanaged') ?? false,
            ...ownerFacts(r, 'owneruser.', toGuid(r._ownerid_value), formatted(r, '_ownerid_value')),
            ownerType: lookupType(r, '_ownerid_value'),
            solutions: [],
            references: [],
            childFlowIds: [],
            trigger: null,
            triggerConditions: [],
            definitionLoaded: false,
            definitionError: null,
        });
    }
    return [...byId.values()];
}

export async function loadSolutionMembership(host: ReadOnlyHost, flows: Flow[], signal: AbortSignal): Promise<void> {
    const byId = new Map(flows.map((f) => [f.workflowId, f]));
    for (const ids of batches([...byId.keys()], ID_BATCH)) {
        const { rows } = await fetchAll(
            host,
            `<entity name='solutioncomponent'>${attributes('objectid')}<filter><condition attribute='componenttype' operator='eq' value='${COMPONENT_TYPE_WORKFLOW}' />` +
                `${inCondition('objectid', ids)}</filter><link-entity name='solution' from='solutionid' to='solutionid' link-type='inner' alias='sol'>` +
                `${attributes('uniquename')}<filter><condition attribute='isvisible' operator='eq' value='1' /></filter></link-entity></entity>`,
            { signal },
        );
        for (const r of rows) {
            const flow = byId.get(toGuid(r.objectid) ?? '');
            const name = str(r, 'sol.uniquename');
            if (flow && name && !SYSTEM_SOLUTIONS.has(name.toLowerCase()) && !flow.solutions.includes(name)) flow.solutions.push(name);
        }
    }
}

/** Calls back per flow so the raw definitions (which can hold secrets) are never collected. */
export async function readDefinitions(
    host: ReadOnlyHost,
    ids: string[],
    signal: AbortSignal,
    onDefinition: (workflowId: string, clientData: string | null) => void,
    onProgress: (done: number) => void,
): Promise<void> {
    let done = 0;
    for (const batch of batches(ids, DEFINITION_BATCH)) {
        const { rows } = await fetchAll(host, `<entity name='workflow'>${attributes('workflowid', 'clientdata')}<filter>${inCondition('workflowid', batch)}</filter></entity>`, { signal });
        for (const r of rows) {
            const id = toGuid(r.workflowid);
            if (id) onDefinition(id, str(r, 'clientdata'));
        }
        onProgress((done += batch.length));
    }
}

export async function getConnectionReferences(host: ReadOnlyHost, signal: AbortSignal): Promise<ConnectionReference[]> {
    const { rows } = await fetchAll(
        host,
        `<entity name='connectionreference'>${attributes(
            'connectionreferenceid',
            'connectionreferencelogicalname',
            'connectionreferencedisplayname',
            'connectorid',
            'connectionid',
            'statecode',
            'ismanaged',
            'modifiedon',
        )}<order attribute='connectionreferencelogicalname' /></entity>`,
        { signal },
    );
    return rows.map((r) => ({
        id: toGuid(r.connectionreferenceid) ?? '',
        logicalName: str(r, 'connectionreferencelogicalname') ?? '',
        displayName: str(r, 'connectionreferencedisplayname'),
        connectorId: str(r, 'connectorid'),
        connectionId: str(r, 'connectionid'),
        isActive: (num(r, 'statecode') ?? 0) === 0,
        isManaged: bool(r, 'ismanaged') ?? false,
        modifiedOn: date(r, 'modifiedon'),
    }));
}

/** Active trigger registrations with their owners. The callback URL column is never requested. */
export async function getTriggerRegistrations(host: ReadOnlyHost, signal: AbortSignal, workflowId?: string): Promise<TriggerRegistration[]> {
    const { rows } = await fetchAll(
        host,
        `<entity name='callbackregistration'>${attributes(
            'callbackregistrationid',
            'name',
            'entityname',
            'sdkmessagename',
            'scope',
            'filterexpression',
            'filteringattributes',
            'createdon',
            'modifiedon',
            'ownerid',
        )}<filter><condition attribute='softdeletestatus' operator='eq' value='0' />${workflowId ? `<condition attribute='name' operator='like' value='${xml(workflowId)}%' />` : ''}</filter><order attribute='entityname' /><order attribute='modifiedon' descending='true' /></entity>`,
        { signal },
    );
    const ownerIds = [...new Set(rows.map((r) => toGuid(r._ownerid_value)).filter((id): id is string => id !== null))];
    const owners = new Map<string, OwnerFacts>();
    for (const ids of batches(ownerIds, ID_BATCH)) {
        const users = await fetchAll(
            host,
            `<entity name='systemuser'>${attributes('systemuserid', 'fullname', 'isdisabled', 'islicensed', 'accessmode', 'applicationid')}<filter>${inCondition('systemuserid', ids)}</filter></entity>`,
            { signal },
        );
        for (const u of users.rows) {
            const id = toGuid(u.systemuserid);
            if (id) owners.set(id, ownerFacts(u, '', id, str(u, 'fullname')));
        }
    }
    return rows.map((r) => {
        const ownerId = toGuid(r._ownerid_value);
        const fallback = formatted(r, '_ownerid_value');
        const owner = (ownerId && owners.get(ownerId)) || ownerFacts({}, '', ownerId, fallback);
        const name = str(r, 'name');
        return {
            ...owner,
            ownerName: owner.ownerName ?? fallback,
            id: toGuid(r.callbackregistrationid) ?? '',
            name,
            entityName: str(r, 'entityname'),
            sdkMessageName: str(r, 'sdkmessagename'),
            scope: num(r, 'scope'),
            filterExpression: str(r, 'filterexpression'),
            filteringAttributes: str(r, 'filteringattributes'),
            createdOn: date(r, 'createdon'),
            modifiedOn: date(r, 'modifiedon'),
            workflowId: flowIdFromRegistrationName(name),
        };
    });
}

export async function getRuns(host: ReadOnlyHost, from: Date, maxRows: number, signal: AbortSignal, onPage: (n: number) => void): Promise<{ runs: RunRecord[]; truncated: boolean }> {
    const { rows, truncated } = await fetchAll(
        host,
        `<entity name='flowrun'>${attributes('name', 'status', 'starttime', 'errorcode', 'errormessage', 'workflow', 'workflowid')}` +
            `<filter><condition attribute='starttime' operator='ge' value='${from.toISOString()}' /></filter></entity>`,
        { signal, maxRows, onPage },
    );
    return {
        truncated,
        runs: rows.map((r) => ({
            workflowId: toGuid(r._workflow_value) ?? toGuid(r.workflowid),
            runName: str(r, 'name'),
            start: date(r, 'starttime'),
            status: str(r, 'status'),
            errorCode: str(r, 'errorcode'),
            errorMessage: str(r, 'errormessage'),
        })),
    };
}

/** 0 means run history in Dataverse is turned off; null means it could not be read. */
export async function getRunRetentionSeconds(host: ReadOnlyHost): Promise<number | null> {
    try {
        const result = await host.queryData('organizations?$select=flowruntimetoliveinseconds');
        return result.value[0] ? num(result.value[0], 'flowruntimetoliveinseconds') : null;
    } catch {
        return null;
    }
}

export async function getSuspensionReasons(host: ReadOnlyHost, ids: string[], signal: AbortSignal): Promise<Map<string, string>> {
    const reasons = new Map<string, string>();
    try {
        for (const batch of batches(ids, ID_BATCH)) {
            const { rows } = await fetchAll(host, `<entity name='workflow'>${attributes('workflowid', 'suspensionreasondetails')}<filter>${inCondition('workflowid', batch)}</filter></entity>`, { signal });
            for (const r of rows) {
                const reason = str(r, 'suspensionreasondetails')?.trim();
                if (reason) reasons.set(toGuid(r.workflowid) ?? '', reason);
            }
        }
    } catch {
        throwIfCancelled(signal);
        // The column does not exist in every organization; the flow is still shown as suspended.
    }
    return reasons;
}

/** Environment id for Power Automate links; null when the organization does not expose it. */
export async function getEnvironmentId(host: ReadOnlyHost): Promise<string | null> {
    try {
        const result = (await host.queryData("RetrieveCurrentOrganization(AccessType=Microsoft.Dynamics.CRM.EndpointAccessType'Default')")) as unknown as { Detail?: Row };
        return result.Detail ? str(result.Detail, 'EnvironmentId') : null;
    } catch {
        return null;
    }
}

/** Counts rows created (or changed) since a moment, with one aggregate query per table. */
export function rowCounter(host: ReadOnlyHost, signal: AbortSignal): (table: string, includeChanges: boolean, since: Date) => Promise<RowCount | null> {
    const metadata = new Map<string, Promise<{ set: string; id: string }>>();
    return async (table, includeChanges, since) => {
        const name = table.trim().toLowerCase();
        if (!/^[a-z0-9_]{1,128}$/.test(name)) return null;
        throwIfCancelled(signal);
        try {
            if (!metadata.has(name)) {
                metadata.set(
                    name,
                    host.getEntityMetadata(name, true, ['LogicalName', 'EntitySetName', 'PrimaryIdAttribute']).then((m) => ({ set: String(m.EntitySetName), id: String(m.PrimaryIdAttribute) })),
                );
            }
            const { set, id } = await metadata.get(name)!;
            const fetch =
                `<fetch aggregate='true'><entity name='${name}'><attribute name='${id}' alias='rowcount' aggregate='count' />` +
                `<filter><condition attribute='${includeChanges ? 'modifiedon' : 'createdon'}' operator='ge' value='${since.toISOString()}' /></filter></entity></fetch>`;
            const result = await host.queryData(`${set}?fetchXml=${encodeURIComponent(fetch)}`);
            return { rows: result.value[0] ? (num(result.value[0], 'rowcount') ?? 0) : 0, atLeast: false };
        } catch (e) {
            throwIfCancelled(signal);
            // Dataverse refuses to aggregate more than 50,000 rows; that alone proves the table is busy.
            return /AggregateQueryRecordLimit|maximum record limit/i.test((e as Error).message) ? { rows: 50_000, atLeast: true } : null;
        }
    };
}

/** Under impersonation this is the impersonated user, which is also who a change is made as. */
export async function getOrganizationAndUser(host: ReadOnlyHost): Promise<{ organizationId: string; userId: string }> {
    const result = (await host.queryData('WhoAmI()')) as unknown as Row;
    const [organizationId, userId] = [toGuid(result.OrganizationId), toGuid(result.UserId)];
    if (!organizationId || !userId) throw new Error('Dataverse did not return the organization and user.');
    return { organizationId, userId };
}
