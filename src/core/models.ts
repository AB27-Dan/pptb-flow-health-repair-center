import type { ConnectionHealth } from './health';

/** Shared data model. Mirrors the XrmToolBox edition so that rule ids and snapshots mean the same thing. */

export type FlowState = 'On' | 'Off' | 'Suspended' | 'Unknown';

/** "Unknown" means the tool could not check something. It is never treated as healthy. */
export type Severity = 'Info' | 'Unknown' | 'Warning' | 'High' | 'Critical';
export const SEVERITY_RANK: Record<Severity, number> = { Info: 0, Unknown: 1, Warning: 2, High: 3, Critical: 4 };

export type FindingStatus = 'Confirmed' | 'Unverified' | 'NotChecked';
export type ReferenceUsageKind = 'ConnectionReference' | 'EmbeddedConnection' | 'Unknown';

export interface Solution {
    id: string;
    uniqueName: string;
    friendlyName: string;
    version: string;
    isManaged: boolean;
}

export interface FlowReferenceUsage {
    definitionKey: string;
    apiName: string | null;
    kind: ReferenceUsageKind;
    connectionReferenceLogicalName: string | null;
    embeddedConnectionName: string | null;
}

export interface DataverseTrigger {
    triggerName: string;
    tableName: string;
    /** 1 Create, 2 Delete, 3 Update, 4 Create/Update, 5 Create/Delete, 6 Update/Delete, 7 all. */
    message: number | null;
    /** 1 User, 2 Business unit, 3 Parent/child business units, 4 Organization. */
    scope: number | null;
    filteringAttributes: string | null;
    filterExpression: string | null;
}

/** Facts about a user that decide whether they can own flows and triggers. Null means unknown. */
export interface OwnerFacts {
    ownerId: string | null;
    ownerName: string | null;
    ownerIsDisabled: boolean | null;
    ownerIsLicensed: boolean | null;
    /** systemuser.accessmode */
    ownerAccessMode: number | null;
    ownerIsApplicationUser: boolean;
}

export interface Flow extends OwnerFacts {
    workflowId: string;
    name: string;
    state: FlowState;
    statusCode: number | null;
    modifiedOn: Date | null;
    isManaged: boolean;
    ownerType: string | null;
    solutions: string[];
    references: FlowReferenceUsage[];
    childFlowIds: string[];
    trigger: DataverseTrigger | null;
    triggerConditions: string[];
    definitionLoaded: boolean;
    definitionError: string | null;
}

export interface ConnectionReference {
    id: string;
    logicalName: string;
    displayName: string | null;
    connectorId: string | null;
    connectionId: string | null;
    isActive: boolean;
    isManaged: boolean;
    modifiedOn: Date | null;
}

/** A Dataverse callbackregistration row. The callback URL is never read. */
export interface TriggerRegistration extends OwnerFacts {
    id: string;
    name: string | null;
    entityName: string | null;
    sdkMessageName: string | null;
    scope: number | null;
    filterExpression: string | null;
    filteringAttributes: string | null;
    createdOn: Date | null;
    modifiedOn: Date | null;
    /** Flow id taken from the registration name; null for older name formats. */
    workflowId: string | null;
}

export interface Finding {
    id: string;
    ruleId: string;
    severity: Severity;
    status: FindingStatus;
    workflowId: string | null;
    flowName: string | null;
    referenceName: string | null;
    title: string;
    description: string;
    recommendedAction: string;
    /** Facts that prove the finding. Never tokens, secrets or callback URLs. */
    evidence: Record<string, string>;
}

export interface AuditSnapshot {
    snapshotId: string;
    capturedOnUtc: string;
    environmentName: string;
    environmentUrl: string;
    /** Plans only run in this organization. Null when it could not be read. */
    organizationId: string | null;
    scopeDescription: string;
    solutionId: string | null;
    toolVersion: string;
    connectionHealth: ConnectionHealth;
    triggersChecked: boolean;
    triggersNote: string;
    flows: Flow[];
    connectionReferences: ConnectionReference[];
    triggerRegistrations: TriggerRegistration[];
    findings: Finding[];
}

export type RunOutcome = 'Succeeded' | 'Failed' | 'Cancelled' | 'Running' | 'Other';

export interface RunRecord {
    workflowId: string | null;
    runName: string | null;
    start: Date | null;
    status: string | null;
    errorCode: string | null;
    errorMessage: string | null;
}

export interface RunBucket {
    start: Date;
    succeeded: number;
    failed: number;
    cancelled: number;
    other: number;
}

export interface FlowRunSummary {
    workflowId: string;
    flowName: string;
    runs: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    lastOutcome: RunOutcome;
    lastFailure: Date | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
}

export interface RunFailure {
    workflowId: string;
    flowName: string;
    runName: string | null;
    start: Date;
    errorCode: string | null;
    errorMessage: string | null;
}

export interface RunStatistics {
    total: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    other: number;
    hourly: boolean;
    buckets: RunBucket[];
    perFlow: FlowRunSummary[];
    recentFailures: RunFailure[];
}

export interface DashboardFlow {
    workflowId: string;
    name: string;
    state: FlowState;
    statusCode: number | null;
    suspensionReason: string | null;
    ownerName: string | null;
    ownerIsDisabled: boolean | null;
    modifiedOn: Date | null;
}

export interface SilentFlow {
    workflowId: string;
    tableName: string;
    since: Date;
    rows: number;
    atLeast: boolean;
    rowKind: 'new' | 'new or changed';
    /** Rows were counted without the flow's filter or scope, so some may not qualify. */
    approximate: boolean;
}

export interface Dashboard {
    refreshed: Date;
    from: Date;
    to: Date;
    flows: DashboardFlow[];
    /** Null when run history could not be read; never shown as zero failures. */
    runs: RunStatistics | null;
    runNote: string;
    /** The row limit was reached, so counts are a lower bound. */
    truncated: boolean;
    silentFlows: SilentFlow[];
    silentNote: string;
}

const MESSAGE_NAMES: Record<number, string> = {
    1: 'Added',
    2: 'Deleted',
    3: 'Modified',
    4: 'Added or modified',
    5: 'Added or deleted',
    6: 'Modified or deleted',
    7: 'Added, modified or deleted',
};
const SCOPE_NAMES: Record<number, string> = { 1: 'User', 2: 'Business unit', 3: 'Parent: child business units', 4: 'Organization' };
const ACCESS_MODES: Record<number, string> = {
    0: 'Read-Write',
    1: 'Administrative',
    2: 'Read',
    3: 'Support user',
    4: 'Non-interactive',
    5: 'Delegated admin',
};

export const messageName = (m: number | null): string => (m === null ? '' : (MESSAGE_NAMES[m] ?? `Event ${m}`));
export const scopeName = (s: number | null): string => (s === null ? '' : (SCOPE_NAMES[s] ?? `Scope ${s}`));
export const accessModeName = (a: number | null): string => (a === null ? 'Unknown' : (ACCESS_MODES[a] ?? `Mode ${a}`));

export const firesOnCreate = (message: number | null): boolean => message !== null && [1, 4, 5, 7].includes(message);
export const firesOnUpdate = (message: number | null): boolean => message !== null && [3, 4, 6, 7].includes(message);

/** Last segment of a connector id, comparable with the api name in a flow definition. */
export function connectorName(connectorId: string | null): string | null {
    const trimmed = connectorId?.trim().replace(/\/+$/, '');
    return trimmed ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : null;
}

/**
 * Owner is enabled but can't be relied on to deliver trigger events: unlicensed, or a special access mode.
 * Application and non-interactive users are normally unlicensed by design, so they are not counted.
 */
export function isUnlicensedOrAdministrative(o: OwnerFacts): boolean {
    if (o.ownerIsDisabled === true || o.ownerIsApplicationUser || o.ownerAccessMode === 4) return false;
    return o.ownerIsLicensed === false || o.ownerAccessMode === 1 || o.ownerAccessMode === 3 || o.ownerAccessMode === 5;
}

export function ownerState(o: OwnerFacts): string {
    if (o.ownerIsDisabled === true) return 'Disabled';
    if (o.ownerIsApplicationUser) return 'Application user';
    if (o.ownerAccessMode === 4) return 'Non-interactive';
    const parts: string[] = [];
    if (o.ownerIsLicensed === false) parts.push('Not licensed');
    if (o.ownerAccessMode !== null && o.ownerAccessMode !== 0) parts.push(accessModeName(o.ownerAccessMode));
    if (parts.length > 0) return parts.join(', ');
    return o.ownerIsDisabled === false ? 'OK' : 'Unknown';
}

const GUID = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?$/i;

/** Normalises a GUID to lower case without braces; null when the text is not a GUID. */
export const toGuid = (value: unknown): string | null => (typeof value === 'string' ? (GUID.exec(value.trim())?.[1]?.toLowerCase() ?? null) : null);

/** Newer registrations are named "<flow id>:..."; older formats can't be linked to a flow. */
export const flowIdFromRegistrationName = (name: string | null): string | null => toGuid(name?.trim().split(':')[0]);
