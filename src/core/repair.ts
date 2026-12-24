import { findConnection, healthOf, type HealthState } from './health';
import {
    connectorName,
    isUnlicensedOrAdministrative,
    ownerState,
    SEVERITY_RANK,
    type AuditSnapshot,
    type ConnectionReference,
    type Flow,
    type FlowState,
    type OwnerFacts,
    type TriggerRegistration,
} from './models';

/**
 * Safe changes: plan -> preflight against live data -> explicit approval -> one write at a time -> verify.
 * Three things can change: the connection of a connection reference, whether a flow is on, and a flow's
 * trigger registration, which is removed while the flow is off and made again by turning the flow on.
 */
export type RepairAction = 'Rebind' | 'TurnOn' | 'TurnOff' | 'RepairTrigger';
export type CheckOutcome = 'Passed' | 'Warning' | 'Failed' | 'NotChecked';
export type ItemStatus = 'Planned' | 'Ready' | 'NeedsReview' | 'Blocked';
export type ResultStatus = 'Succeeded' | 'Failed' | 'Uncertain' | 'Skipped';

export interface Check {
    name: string;
    outcome: CheckOutcome;
    detail: string;
}
export interface RepairItem {
    id: string;
    action: RepairAction;
    targetId: string;
    targetName: string;
    /** Connection id or flow state in the audit. */
    before: string;
    after: string;
    /** Rebind only: connector of the new connection, and where that connection was found. */
    connector: string | null;
    source: string;
    impactedFlows: string[];
    checks: Check[];
    status: ItemStatus;
}
export interface RepairPlan {
    id: string;
    organizationId: string | null;
    environmentName: string;
    environmentUrl: string;
    snapshotId: string;
    /** Lets a connection whose sign-in was not checked be used. Off by default and recorded in the report. */
    allowUnverified: boolean;
    items: RepairItem[];
}
export interface ItemResult {
    itemId: string;
    action: RepairAction;
    targetId: string;
    targetName: string;
    connector: string | null;
    before: string;
    requested: string;
    /** Read back after the change. */
    observed: string | null;
    status: ResultStatus;
    message: string;
    completedUtc: string | null;
}
export interface Execution {
    id: string;
    planId: string;
    snapshotId: string;
    organizationId: string | null;
    environmentName: string;
    environmentUrl: string;
    executedBy: string;
    toolVersion: string;
    allowUnverified: boolean;
    startedUtc: string;
    completedUtc: string;
    items: ItemResult[];
}

export type LiveRegistration = Pick<TriggerRegistration, 'id' | 'entityName' | 'workflowId'> & OwnerFacts;

/** Live access to Dataverse. The three write methods are the only ones in the tool. */
export interface RepairGateway {
    /** Never cached: ToolBox can switch the connection while a plan runs. */
    organizationId(): Promise<string>;
    currentUser(): Promise<OwnerFacts>;
    reference(id: string): Promise<{ connectorId: string | null; connectionId: string; isActive: boolean } | null>;
    flow(id: string): Promise<{ state: FlowState } | null>;
    canWrite(table: 'workflow' | 'connectionreference', id: string): Promise<boolean>;
    bindReference(id: string, connectionId: string): Promise<void>;
    setFlowState(id: string, state: 'On' | 'Off'): Promise<void>;
    /** Active registrations named after this flow. */
    registrations(workflowId: string): Promise<LiveRegistration[]>;
    canDeleteRegistration(id: string): Promise<boolean>;
    deleteRegistration(id: string): Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const CONNECTION_CHECK = 'New connection signs in';

export const describeItem = (i: Pick<RepairItem, 'action' | 'targetName'>): string =>
    i.action === 'RepairTrigger' ? `Repair the trigger of '${i.targetName}'` : i.action === 'Rebind' ? `Change the connection of '${i.targetName}'` : `Turn ${i.action === 'TurnOn' ? 'on' : 'off'} '${i.targetName}'`;

// ---- Planning (never touches Dataverse)

export function createPlan(s: Pick<AuditSnapshot, 'organizationId' | 'environmentName' | 'environmentUrl' | 'snapshotId'>, items: RepairItem[]): RepairPlan {
    return { id: crypto.randomUUID(), organizationId: s.organizationId, environmentName: s.environmentName, environmentUrl: s.environmentUrl, snapshotId: s.snapshotId, allowUnverified: false, items };
}

const newItem = (item: Omit<RepairItem, 'id' | 'checks' | 'status'>): RepairItem => ({ ...item, id: crypto.randomUUID(), checks: [], status: 'Planned' });

/** Flows already in the desired state are left out. Children go on before the flows that call them, and off after. */
export function planFlowStates(s: AuditSnapshot, flows: Flow[], desired: 'On' | 'Off'): RepairItem[] {
    const wanted = new Map(flows.filter((f) => f.state !== desired).map((f) => [f.workflowId, f]));
    const ordered: Flow[] = [];
    const visited = new Set<string>();
    const visit = (f: Flow): void => {
        if (visited.has(f.workflowId)) return;
        visited.add(f.workflowId);
        // Go through flows that aren't changed too: A calls B calls C must hold when only A and C are ticked.
        for (const id of f.childFlowIds) {
            const child = wanted.get(id) ?? s.flows.find((x) => x.workflowId === id);
            if (child) visit(child);
        }
        if (wanted.has(f.workflowId)) ordered.push(f);
    };
    wanted.forEach(visit);
    if (desired === 'Off') ordered.reverse();
    return ordered.map((f) =>
        newItem({ action: desired === 'On' ? 'TurnOn' : 'TurnOff', targetId: f.workflowId, targetName: f.name, before: f.state, after: desired, connector: null, source: '', impactedFlows: [f.name] }),
    );
}

export const flowsUsing = (s: AuditSnapshot, logicalName: string): Flow[] =>
    s.flows.filter((f) => f.references.some((r) => r.kind === 'ConnectionReference' && r.connectionReferenceLogicalName?.toLowerCase() === logicalName.toLowerCase()));

export interface Candidate {
    connectionId: string;
    displayName: string | null;
    usedBy: string[];
    health: HealthState;
}
const HEALTH_ORDER: HealthState[] = ['Connected', 'NoStatus', 'NotVisible', 'NotChecked', 'Error'];

/** Connections of the same connector: those other references use, and those the Power Platform API listed. */
export function rebindCandidates(s: AuditSnapshot, reference: ConnectionReference): Candidate[] {
    const connector = connectorName(reference.connectorId)?.toLowerCase();
    const found = new Map<string, Candidate>();
    const add = (id: string): Candidate => {
        const k = id.toLowerCase();
        const entry = found.get(k) ?? { connectionId: id, displayName: findConnection(s.connectionHealth, id)?.displayName ?? null, usedBy: [], health: healthOf(s.connectionHealth, id) };
        found.set(k, entry);
        return entry;
    };
    for (const other of s.connectionReferences) {
        const id = other.connectionId?.trim();
        if (!id || !connector || other.id === reference.id || connectorName(other.connectorId)?.toLowerCase() !== connector || same(id, reference.connectionId ?? '')) continue;
        add(id).usedBy.push(other.logicalName);
    }
    for (const c of s.connectionHealth.connections ?? []) {
        if (connector && c.connector?.toLowerCase() === connector && !same(c.id, reference.connectionId ?? '')) add(c.id);
    }
    return [...found.values()].sort((a, b) => HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health) || b.usedBy.length - a.usedBy.length);
}

export const planRebind = (s: AuditSnapshot, reference: ConnectionReference, candidate: Candidate): RepairItem =>
    newItem({
        action: 'Rebind',
        targetId: reference.id,
        targetName: reference.logicalName,
        before: reference.connectionId?.trim() ?? '',
        after: candidate.connectionId,
        connector: connectorName(reference.connectorId),
        source: candidate.usedBy.length > 0 ? `Also used by ${candidate.usedBy.join(', ')}` : 'Not used by another reference',
        impactedFlows: flowsUsing(s, reference.logicalName).map((f) => f.name),
    });

const TRIGGER_RULES = ['FHRC016', 'FHRC017', 'FHRC018', 'FHRC019'];

/** Flows that are On and have a missing, badly owned or duplicate trigger registration. */
export const flowsWithTriggerProblem = (s: AuditSnapshot): Flow[] => {
    const ids = new Set(s.findings.filter((f) => TRIGGER_RULES.includes(f.ruleId)).map((f) => f.workflowId));
    return s.flows.filter((f) => f.state === 'On' && f.trigger && ids.has(f.workflowId));
};

export const planTriggerRepairs = (flows: Flow[]): RepairItem[] =>
    flows.map((f) => newItem({ action: 'RepairTrigger', targetId: f.workflowId, targetName: f.name, before: 'On', after: 'On', connector: null, source: '', impactedFlows: [f.name] }));

/** A repaired trigger can't be put back: the old registration is gone, and it was the problem. */
export const isReversible = (r: ItemResult): boolean => r.status === 'Succeeded' && r.action !== 'RepairTrigger' && (r.action !== 'Rebind' || r.before !== '');

/** Reverses the changes that succeeded. It goes through preflight and approval like any other plan. */
export function planRollback(e: Execution): RepairPlan {
    const items = e.items
        .filter(isReversible)
        .reverse()
        .map((r) =>
            newItem({
                action: r.action === 'Rebind' ? 'Rebind' : r.action === 'TurnOn' ? 'TurnOff' : 'TurnOn',
                targetId: r.targetId,
                targetName: r.targetName,
                before: r.observed ?? r.requested,
                after: r.action === 'Rebind' ? r.before : r.action === 'TurnOn' ? 'Off' : 'On',
                connector: r.connector,
                source: r.action === 'Rebind' ? 'Connection used before the change' : '',
                impactedFlows: r.action === 'Rebind' ? [] : [r.targetName],
            }),
        );
    return createPlan(e, items);
}

// ---- Preflight (read-only)

export async function preflight(plan: RepairPlan, audit: AuditSnapshot | null, gateway: RepairGateway, signal: AbortSignal, onProgress: (done: number) => void = () => undefined): Promise<void> {
    // Findings and dependencies only help when they describe the same environment.
    const snapshot = audit && audit.organizationId === plan.organizationId ? audit : null;
    // A cancelled run must not leave an older "Ready" behind.
    for (const item of plan.items) Object.assign(item, { checks: [], status: 'Planned' });
    let environment: Check;
    try {
        const live = await gateway.organizationId();
        environment =
            plan.organizationId && live === plan.organizationId
                ? { name: 'Same environment as the audit', outcome: 'Passed', detail: plan.environmentName }
                : { name: 'Same environment as the audit', outcome: 'Failed', detail: 'You are connected to a different environment than this plan was made for.' };
    } catch (e) {
        environment = { name: 'Same environment as the audit', outcome: 'NotChecked', detail: message(e) };
    }
    const user = await gateway.currentUser().catch(() => null);
    let done = 0;
    for (const item of plan.items) {
        if (signal.aborted) return;
        item.checks = [environment];
        try {
            item.checks.push(...(item.action === 'Rebind' ? await checkRebind(item, snapshot, gateway) : item.action === 'RepairTrigger' ? await checkTrigger(item, snapshot, gateway, user) : await checkFlow(item, plan, snapshot, gateway, user)));
        } catch (e) {
            item.checks.push({ name: 'Read live data', outcome: 'NotChecked', detail: message(e) });
        }
        item.status = decide(item, plan.allowUnverified);
        onProgress(++done);
    }
}

export function decide(item: RepairItem, allowUnverified: boolean): ItemStatus {
    if (item.checks.length === 0) return 'Planned';
    if (item.checks.some((c) => c.outcome === 'Failed')) return 'Blocked';
    const unknown = item.checks.filter((c) => c.outcome === 'NotChecked');
    return unknown.length === 0 || (allowUnverified && unknown.every((c) => c.name === CONNECTION_CHECK)) ? 'Ready' : 'NeedsReview';
}

async function writeCheck(gateway: RepairGateway, table: 'workflow' | 'connectionreference', id: string): Promise<Check> {
    const name = 'You have write access';
    try {
        return (await gateway.canWrite(table, id)) ? { name, outcome: 'Passed', detail: '' } : { name, outcome: 'Failed', detail: 'Your account cannot change this record.' };
    } catch (e) {
        return { name, outcome: 'NotChecked', detail: message(e) };
    }
}
const unchanged = (before: string, now: string): Check => ({
    name: 'Unchanged since the audit',
    outcome: same(before, now) ? 'Passed' : 'Failed',
    detail: same(before, now) ? `Now: ${now || '(none)'}` : `Was '${before || '(none)'}', now '${now || '(none)'}'. Run the audit again.`,
});

function connectionCheck(item: RepairItem, snapshot: AuditSnapshot | null): Check {
    const state = snapshot ? healthOf(snapshot.connectionHealth, item.after) : 'NotChecked';
    if (state === 'Connected') return { name: CONNECTION_CHECK, outcome: 'Passed', detail: `Working when the audit ran. ${item.source}.` };
    if (state === 'Error') return { name: CONNECTION_CHECK, outcome: 'Failed', detail: findConnection(snapshot!.connectionHealth, item.after)!.detail };
    return { name: CONNECTION_CHECK, outcome: 'NotChecked', detail: `Not known whether this connection still signs in. ${item.source}.` };
}

async function checkRebind(item: RepairItem, snapshot: AuditSnapshot | null, gateway: RepairGateway): Promise<Check[]> {
    const live = await gateway.reference(item.targetId);
    if (!live) return [{ name: 'Still exists', outcome: 'Failed', detail: 'The connection reference no longer exists.' }];
    const connector = connectorName(live.connectorId);
    const checks: Check[] = [unchanged(item.before, live.connectionId)];
    if (same(live.connectionId, item.after)) checks.push({ name: 'Is a change', outcome: 'Failed', detail: 'The reference already uses this connection.' });
    checks.push(
        !connector || !item.connector
            ? { name: 'Same connector', outcome: 'NotChecked', detail: 'The connector is unknown.' }
            : { name: 'Same connector', outcome: same(connector, item.connector) ? 'Passed' : 'Failed', detail: same(connector, item.connector) ? connector : `The reference is for '${connector}', the connection for '${item.connector}'.` },
        connectionCheck(item, snapshot),
        await writeCheck(gateway, 'connectionreference', item.targetId),
    );
    if (!live.isActive) checks.push({ name: 'Reference is active', outcome: 'Warning', detail: 'The reference is inactive, so flows still will not run.' });
    if (snapshot) {
        const flows = flowsUsing(snapshot, item.targetName).map((f) => f.name);
        const partial = snapshot.solutionId ? ' Only one solution was audited, so other flows may use it too.' : '';
        checks.push({ name: 'Affected flows', outcome: flows.length > 1 || partial ? 'Warning' : 'Passed', detail: `${flows.length} flow(s): ${flows.join(', ') || 'none'}.${partial} Canvas apps are not checked.` });
    } else {
        checks.push({ name: 'Affected flows', outcome: 'Warning', detail: 'Not known without an audit of this environment.' });
    }
    return checks;
}

async function checkFlow(item: RepairItem, plan: RepairPlan, snapshot: AuditSnapshot | null, gateway: RepairGateway, user: OwnerFacts | null): Promise<Check[]> {
    const live = await gateway.flow(item.targetId);
    if (!live) return [{ name: 'Still exists', outcome: 'Failed', detail: 'The flow no longer exists.' }];
    const checks: Check[] = [unchanged(item.before, live.state)];
    if (live.state === item.after) checks.push({ name: 'Is a change', outcome: 'Failed', detail: `The flow is already ${live.state}.` });
    checks.push(await writeCheck(gateway, 'workflow', item.targetId));

    const planned = new Map(plan.items.map((i) => [i.targetId, i.after]));
    const flow = snapshot?.flows.find((f) => f.workflowId === item.targetId);
    if (item.action === 'TurnOff') {
        checks.push({ name: 'Effect', outcome: 'Warning', detail: 'The flow does not run again until it is turned on.' });
        const callers = snapshot?.flows.filter((f) => f.childFlowIds.includes(item.targetId) && (planned.get(f.workflowId) ?? f.state) === 'On').map((f) => f.name) ?? [];
        if (callers.length > 0) checks.push({ name: 'Called by other flows', outcome: 'Warning', detail: `These flows are on and will fail when they call it: ${callers.join(', ')}.` });
        return checks;
    }

    const blocking = snapshot?.findings.filter((f) => f.workflowId === item.targetId && SEVERITY_RANK[f.severity] >= SEVERITY_RANK.High) ?? [];
    checks.push(
        blocking.length > 0
            ? { name: 'Audit findings', outcome: 'Failed', detail: `Fix first: ${[...new Set(blocking.map((f) => `${f.title} (${f.ruleId})`))].join(', ')}.` }
            : { name: 'Audit findings', outcome: snapshot ? 'Passed' : 'Warning', detail: snapshot ? 'Connections are not tested, so turning it on can still fail.' : 'Not known without an audit of this environment.' },
    );
    const off = flow?.childFlowIds.filter((id) => (planned.get(id) ?? snapshot!.flows.find((f) => f.workflowId === id)?.state) !== 'On') ?? [];
    if (off.length > 0) {
        const names = off.map((id) => snapshot!.flows.find((f) => f.workflowId === id)?.name ?? `${id} (outside this audit)`);
        checks.push({ name: 'Child flows are on', outcome: 'Warning', detail: `Not on, or unknown: ${names.join(', ')}.` });
    }
    // Whoever turns the flow on becomes the owner of its trigger registration (see FHRC017 and FHRC018).
    if (flow?.trigger) {
        const name = 'Trigger owner after this change';
        if (!user) checks.push({ name, outcome: 'Warning', detail: 'Your account could not be read. Use an active, licensed account.' });
        else if (user.ownerIsDisabled || isUnlicensedOrAdministrative(user))
            checks.push({ name, outcome: 'Warning', detail: `The trigger will belong to ${user.ownerName} (${ownerState(user)}). The flow can then be On but never run. Use an active, licensed account instead.` });
        else checks.push({ name, outcome: 'Passed', detail: `${user.ownerName} (${ownerState(user)})` });
    }
    return checks;
}

async function checkTrigger(item: RepairItem, snapshot: AuditSnapshot | null, gateway: RepairGateway, user: OwnerFacts | null): Promise<Check[]> {
    const live = await gateway.flow(item.targetId);
    if (!live) return [{ name: 'Still exists', outcome: 'Failed', detail: 'The flow no longer exists.' }];
    const checks: Check[] = [unchanged(item.before, live.state), await writeCheck(gateway, 'workflow', item.targetId)];

    // The new registration belongs to whoever turns the flow on, so the wrong account would repeat the problem.
    const name = 'New trigger owner';
    if (!user) checks.push({ name, outcome: 'NotChecked', detail: 'Your account could not be read.' });
    else if (user.ownerIsDisabled || isUnlicensedOrAdministrative(user))
        checks.push({ name, outcome: 'Failed', detail: `The new trigger would belong to ${user.ownerName} (${ownerState(user)}), which causes the same problem. Connect, or impersonate, as an active, licensed account.` });
    else checks.push({ name, outcome: ownerState(user) === 'Unknown' ? 'NotChecked' : 'Passed', detail: `${user.ownerName} (${ownerState(user)})` });

    const old = await gateway.registrations(item.targetId);
    checks.push({ name: 'Registrations now', outcome: 'Passed', detail: old.length === 0 ? 'None.' : old.map((r) => `${r.ownerName} (${ownerState(r)})`).join(', ') });
    for (const r of old) {
        const allowed = await gateway.canDeleteRegistration(r.id);
        // Turning the flow off normally removes a registration whose owner is disabled, so there it is not a must.
        if (!allowed) checks.push({ name: 'You can remove the old registration', outcome: r.ownerIsDisabled ? 'Warning' : 'Failed', detail: `Your account cannot delete the registration of ${r.ownerName}.` });
    }

    // The flow has to come back on, so anything that can stop that matters here.
    const blocking = snapshot?.findings.filter((f) => f.workflowId === item.targetId && SEVERITY_RANK[f.severity] >= SEVERITY_RANK.High && !TRIGGER_RULES.includes(f.ruleId)) ?? [];
    if (!snapshot) checks.push({ name: 'Audit findings', outcome: 'NotChecked', detail: 'Run an audit of this environment first.' });
    else if (blocking.length > 0) checks.push({ name: 'Audit findings', outcome: 'Failed', detail: `Fix first, or the flow may not turn on again: ${[...new Set(blocking.map((f) => `${f.title} (${f.ruleId})`))].join(', ')}.` });
    else checks.push({ name: 'Audit findings', outcome: 'Passed', detail: 'Nothing else is wrong with this flow.' });

    checks.push({ name: 'Effect', outcome: 'Warning', detail: 'The flow is turned off for a short time. Changes made to rows in that time do not start it. This cannot be rolled back.' });
    if (old.length === 0 && snapshot?.findings.some((f) => f.workflowId === item.targetId && f.ruleId === 'FHRC016' && f.status !== 'Confirmed'))
        checks.push({ name: 'Older registrations', outcome: 'Warning', detail: 'An older registration on this table may belong to this flow. The tool cannot tell and leaves it alone, so check afterwards that the flow does not run twice.' });
    return checks;
}

// ---- Execution

const VERIFY_ATTEMPTS = 4;
/** After these errors the change may still have been made, so an unchanged value proves nothing yet. */
const AMBIGUOUS = /request failed|time[d-]? ?out|socket|ECONN|HTTP 5\d\d/i;

export interface ExecuteOptions {
    toolVersion: string;
    signal: AbortSignal;
    onProgress?: (done: number, total: number, text: string) => void;
    wait?: () => Promise<void>;
}

/** Runs approved, Ready items one at a time. A write is never retried. Never throws. */
export async function execute(plan: RepairPlan, approved: Set<string>, gateway: RepairGateway, options: ExecuteOptions): Promise<Execution> {
    const { signal, onProgress, wait = () => new Promise((r) => setTimeout(r, 2000)) } = options;
    const user = await gateway.currentUser().catch(() => null);
    const result: Execution = {
        id: crypto.randomUUID(),
        planId: plan.id,
        snapshotId: plan.snapshotId,
        organizationId: plan.organizationId,
        environmentName: plan.environmentName,
        environmentUrl: plan.environmentUrl,
        executedBy: user?.ownerName ?? 'Unknown',
        toolVersion: options.toolVersion,
        allowUnverified: plan.allowUnverified,
        startedUtc: new Date().toISOString(),
        completedUtc: '',
        items: [],
    };
    const total = plan.items.filter((i) => approved.has(i.id) && i.status === 'Ready').length;
    let done = 0;
    for (const item of plan.items) {
        const outcome: ItemResult = {
            itemId: item.id,
            action: item.action,
            targetId: item.targetId,
            targetName: item.targetName,
            connector: item.connector,
            before: item.before,
            requested: item.after,
            observed: null,
            status: 'Skipped',
            message: '',
            completedUtc: null,
        };
        result.items.push(outcome);
        if (item.status !== 'Ready') outcome.message = 'It did not pass the checks, so nothing was changed.';
        else if (!approved.has(item.id)) outcome.message = 'Not approved.';
        else if (signal.aborted) outcome.message = 'Cancelled before this change.';
        else {
            onProgress?.(done++, total, describeItem(item));
            await (item.action === 'RepairTrigger' ? repairTrigger : executeItem)(item, outcome, plan, gateway, wait);
            outcome.completedUtc = new Date().toISOString();
        }
    }
    result.completedUtc = new Date().toISOString();
    return result;
}

async function readValue(item: RepairItem, gateway: RepairGateway): Promise<string | null> {
    return item.action === 'Rebind' ? ((await gateway.reference(item.targetId))?.connectionId ?? null) : ((await gateway.flow(item.targetId))?.state ?? null);
}

async function executeItem(item: RepairItem, outcome: ItemResult, plan: RepairPlan, gateway: RepairGateway, wait: () => Promise<void>): Promise<void> {
    const finish = (status: ResultStatus, text: string): void => {
        outcome.status = status;
        outcome.message = text;
    };
    try {
        const current = await readValue(item, gateway);
        if (current === null) return finish('Skipped', 'It no longer exists. Nothing was changed.');
        outcome.observed = current;
        if (!same(current, item.before)) return finish('Skipped', `It changed after preflight (now '${current || '(none)'}'). Nothing was changed.`);
        // Last thing before the write, for every item: the connection can be switched at any moment.
        if (!plan.organizationId || (await gateway.organizationId()) !== plan.organizationId) return finish('Skipped', 'Connected to a different environment than the plan. Nothing was changed.');
    } catch (e) {
        return finish('Failed', `The current state could not be read, so nothing was changed. ${message(e)}`);
    }

    let writeError: string | null = null;
    try {
        if (item.action === 'Rebind') await gateway.bindReference(item.targetId, item.after);
        else await gateway.setFlowState(item.targetId, item.action === 'TurnOn' ? 'On' : 'Off');
    } catch (e) {
        writeError = message(e);
    }

    for (let attempt = 1; ; attempt++) {
        try {
            // A switched connection would otherwise make another environment look like the result.
            if ((await gateway.organizationId()) !== plan.organizationId) return finish('Uncertain', 'The connection was switched during the change, so it could not be verified. Check it in the original environment.');
            outcome.observed = await readValue(item, gateway);
        } catch (e) {
            return finish('Uncertain', `The change could not be verified. ${message(e)}${writeError ? ` Write error: ${writeError}` : ''}`);
        }
        if (outcome.observed !== null && same(outcome.observed, item.after)) return finish('Succeeded', writeError ? `Changed and verified, although an error was reported: ${writeError}` : 'Changed and verified.');
        if (writeError && !AMBIGUOUS.test(writeError) && outcome.observed !== null && same(outcome.observed, item.before)) return finish('Failed', `Not changed. ${writeError}`);
        if (attempt >= VERIFY_ATTEMPTS) return finish('Uncertain', `The change could not be confirmed (now '${outcome.observed ?? 'missing'}'). Check it before trying again.${writeError ? ` Write error: ${writeError}` : ''}`);
        await wait();
    }
}

/** Off -> remove registrations that are left -> On -> check that there is exactly one new registration. */
async function repairTrigger(item: RepairItem, outcome: ItemResult, plan: RepairPlan, gateway: RepairGateway, wait: () => Promise<void>): Promise<void> {
    const finish = (status: ResultStatus, text: string): void => {
        outcome.status = status;
        outcome.message = text;
    };
    const setState = async (state: 'On' | 'Off'): Promise<ItemResult> => {
        const step: ItemResult = { ...outcome };
        const [action, before] = state === 'On' ? (['TurnOn', 'Off'] as const) : (['TurnOff', 'On'] as const);
        await executeItem({ ...item, action, before, after: state }, step, plan, gateway, wait);
        outcome.observed = step.observed;
        return step;
    };
    const sameEnvironment = async (): Promise<boolean> => (await gateway.organizationId()) === plan.organizationId;

    let old: LiveRegistration[];
    try {
        const user = await gateway.currentUser();
        if (user.ownerIsDisabled || isUnlicensedOrAdministrative(user)) return finish('Skipped', `The new trigger would belong to ${user.ownerName} (${ownerState(user)}). Nothing was changed.`);
        old = await gateway.registrations(item.targetId);
    } catch (e) {
        return finish('Skipped', `The current state could not be read, so nothing was changed. ${message(e)}`);
    }

    const off = await setState('Off');
    if (off.status !== 'Succeeded') return finish(off.status, off.status === 'Uncertain' ? `The flow may be OFF now; check it. ${off.message}` : off.message);

    // From here on the flow is off. Whatever goes wrong, it is turned on again.
    let problem = '';
    try {
        // Turning a flow off removes some registrations by itself, after a moment.
        let left = await gateway.registrations(item.targetId);
        for (let attempt = 1; left.length > 0 && attempt < VERIFY_ATTEMPTS; attempt++) {
            await wait();
            left = await gateway.registrations(item.targetId);
        }
        for (const r of left) {
            if (!(await sameEnvironment())) throw new Error('The connection was switched.');
            if (r.workflowId !== item.targetId || (await gateway.flow(item.targetId))?.state !== 'Off') throw new Error('The flow changed during the repair.');
            await gateway.deleteRegistration(r.id);
        }
        if (left.length > 0 && (await gateway.registrations(item.targetId)).length > 0) throw new Error('It is still there after deleting it.');
    } catch (e) {
        problem = ` The old registration could not be removed: ${message(e)}`;
    }

    const on = await setState('On');
    if (on.status !== 'Succeeded') return finish(on.status === 'Uncertain' ? 'Uncertain' : 'Failed', `THE FLOW IS OFF, or may be. Turn it on in Power Automate. ${on.message}${problem}`);
    if (problem) return finish('Failed', `The flow is on again, but its trigger was not repaired.${problem}`);

    try {
        const known = new Set(old.map((r) => r.id));
        let now: LiveRegistration[] = [];
        for (let attempt = 1; attempt <= 2 * VERIFY_ATTEMPTS; attempt++) {
            if (!(await sameEnvironment())) return finish('Uncertain', 'The flow is on, but the connection was switched before its new trigger could be checked.');
            now = await gateway.registrations(item.targetId);
            if (now.some((r) => !known.has(r.id))) break;
            await wait();
        }
        const owners = now.map((r) => `${r.ownerName} (${ownerState(r)})`).join(', ');
        if (now.length === 1 && !known.has(now[0].id) && now[0].ownerIsDisabled !== true && !isUnlicensedOrAdministrative(now[0])) return finish('Succeeded', `The flow is on and has a new trigger registration, owned by ${owners}. Test it with a new row.`);
        return finish('Uncertain', now.length === 0 ? 'The flow is on, but its new registration is not there yet. Run the audit again in a few minutes.' : `The flow is on, but its registrations are not as expected: ${owners}. Run the audit again.`);
    } catch (e) {
        return finish('Uncertain', `The flow is on, but its new trigger could not be checked. ${message(e)}`);
    }
}
