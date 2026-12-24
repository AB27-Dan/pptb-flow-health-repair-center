import { runAudit } from '../src/core/audit';
import type { AuditSnapshot, ConnectionReference, Dashboard, DashboardFlow, Finding, Flow, FlowReferenceUsage, TriggerRegistration } from '../src/core/models';
import { NOT_CHECKED } from '../src/core/health';
import { AuditContext } from '../src/core/rules';
import { buildStatistics } from '../src/core/stats';

let counter = 0;
export const guid = (): string => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
export const daysAgo = (days: number): Date => new Date(Date.now() - days * 86_400_000);

export const uses = (reference: string, apiName = 'shared_office365'): FlowReferenceUsage => ({
    definitionKey: apiName,
    apiName,
    kind: 'ConnectionReference',
    connectionReferenceLogicalName: reference,
    embeddedConnectionName: null,
});

export const flow = (overrides: Partial<Flow> = {}): Flow => ({
    workflowId: guid(),
    name: 'Handle new notes',
    state: 'On',
    statusCode: 2,
    modifiedOn: daysAgo(60),
    isManaged: false,
    ownerId: guid(),
    ownerName: 'Service Account',
    ownerType: 'systemuser',
    ownerIsDisabled: false,
    ownerIsLicensed: true,
    ownerAccessMode: 0,
    ownerIsApplicationUser: false,
    solutions: ['SampleSolution'],
    references: [],
    childFlowIds: [],
    trigger: null,
    triggerConditions: [],
    definitionLoaded: true,
    definitionError: null,
    ...overrides,
});

export const triggerFlow = (overrides: Partial<Flow> = {}, message = 1, scope = 4): Flow =>
    flow({ trigger: { triggerName: 'When_a_row_is_added', tableName: 'annotation', message, scope, filteringAttributes: null, filterExpression: null }, ...overrides });

export const reference = (logicalName: string, overrides: Partial<ConnectionReference> = {}): ConnectionReference => ({
    id: guid(),
    logicalName,
    displayName: null,
    connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365',
    connectionId: 'conn-1',
    isActive: true,
    isManaged: false,
    modifiedOn: null,
    ...overrides,
});

export const registration = (owner: Flow | null, overrides: Partial<TriggerRegistration> = {}): TriggerRegistration => ({
    id: guid(),
    name: owner ? `${owner.workflowId}:MTA` : 'old format',
    entityName: 'annotation',
    sdkMessageName: 'Create',
    scope: 4,
    filterExpression: null,
    filteringAttributes: null,
    createdOn: null,
    modifiedOn: new Date('2026-01-15T10:00:00Z'),
    ownerId: guid(),
    ownerName: 'Trigger Owner',
    ownerIsDisabled: false,
    ownerIsLicensed: true,
    ownerAccessMode: 0,
    ownerIsApplicationUser: false,
    workflowId: owner?.workflowId ?? null,
    ...overrides,
});

export const findings = (flows: Flow[], references: ConnectionReference[] = [], registrations: TriggerRegistration[] | null = null, full = true): Finding[] =>
    runAudit(new AuditContext(flows, references, full, registrations ?? [], registrations !== null));

export const snapshot = (flows: Flow[], found: Finding[]): AuditSnapshot => ({
    snapshotId: guid(),
    capturedOnUtc: '2026-01-15T10:00:00.000Z',
    environmentName: 'DEV',
    environmentUrl: 'https://dev.example',
    organizationId: 'org-1',
    scopeDescription: 'All cloud flows',
    solutionId: null,
    toolVersion: 'test',
    connectionHealth: NOT_CHECKED,
    triggersChecked: true,
    triggersNote: '',
    flows,
    connectionReferences: [],
    triggerRegistrations: [],
    findings: found,
});

export interface Runs {
    statuses: string[];
    code?: string;
    message?: string;
}
/** Dashboard for one flow; the first status is the oldest run. */
export function dashboard(source: Flow | DashboardFlow, runs: Runs = { statuses: [] }): Dashboard {
    const [from, to] = [daysAgo(7), new Date()];
    const records = runs.statuses.map((status, i) => ({
        workflowId: source.workflowId,
        runName: `run-${i}`,
        start: new Date(to.getTime() - (runs.statuses.length - i) * 60_000),
        status,
        errorCode: runs.code ?? null,
        errorMessage: runs.message ?? null,
    }));
    return {
        refreshed: to,
        from,
        to,
        flows: [{ suspensionReason: null, ...source }],
        runs: buildStatistics(records, new Map([[source.workflowId, source.name]]), from, to),
        runNote: '',
        truncated: false,
        silentFlows: [],
        silentNote: '',
    };
}
