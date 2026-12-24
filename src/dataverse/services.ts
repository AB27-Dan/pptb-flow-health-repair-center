import { runAudit } from '../core/audit';
import type { AuditSnapshot, Dashboard, Flow, Solution, TriggerRegistration } from '../core/models';
import type { ConnectionHealth } from '../core/health';
import { parseDefinition } from '../core/parser';
import { AuditContext } from '../core/rules';
import { detectSilentFlows } from '../core/silent';
import { buildStatistics } from '../core/stats';
import { throwIfCancelled, type ReadOnlyHost } from './client';
import * as q from './queries';

export type Progress = (percent: number, message: string) => void;
export const MAX_RUNS = 50_000;

export interface AuditRequest {
    environmentName: string;
    environmentUrl: string;
    toolVersion: string;
    solution: Solution | null;
    /** Reads connection sign-in statuses. Never throws. */
    readHealth: () => Promise<ConnectionHealth>;
}

/** Reads everything the rules need and evaluates them. Never writes to Dataverse. */
export async function audit(host: ReadOnlyHost, request: AuditRequest, signal: AbortSignal, progress: Progress): Promise<AuditSnapshot> {
    // Read before anything else, so a connection switched during the audit can't end up in a plan.
    const organizationId = await q.getOrganizationAndUser(host).then((o) => o.organizationId, () => null);
    throwIfCancelled(signal);
    progress(5, 'Loading cloud flows...');
    const flows = await q.getFlows(host, request.solution?.id ?? null, signal, (n) => progress(5, `Loading cloud flows... ${n}`));
    progress(15, `Loading solution membership for ${flows.length} flows...`);
    await q.loadSolutionMembership(host, flows, signal);
    progress(22, 'Loading connection references...');
    const connectionReferences = await q.getConnectionReferences(host, signal);

    progress(26, 'Checking connections...');
    const connectionHealth = await request.readHealth();
    throwIfCancelled(signal);

    progress(28, 'Reading flow definitions...');
    const byId = new Map(flows.map((f) => [f.workflowId, f]));
    await q.readDefinitions(
        host,
        [...byId.keys()],
        signal,
        (id, clientData) => {
            const flow = byId.get(id);
            if (!flow) return;
            const parsed = parseDefinition(clientData);
            Object.assign(flow, {
                definitionLoaded: true,
                definitionError: parsed.error,
                references: parsed.references,
                childFlowIds: parsed.childFlowIds,
                trigger: parsed.trigger,
                triggerConditions: parsed.triggerConditions,
            } satisfies Partial<Flow>);
        },
        (done) => progress(28 + Math.round((55 * done) / Math.max(1, flows.length)), `Reading flow definitions... ${Math.min(done, flows.length)}/${flows.length}`),
    );
    for (const flow of flows) {
        if (!flow.definitionLoaded) flow.definitionError = 'The flow definition could not be retrieved (check read privileges on Process).';
    }

    progress(86, 'Reading trigger registrations...');
    let triggerRegistrations: TriggerRegistration[] = [];
    let triggersChecked = false;
    let triggersNote: string;
    try {
        triggerRegistrations = await q.getTriggerRegistrations(host, signal);
        triggersChecked = true;
        triggersNote = `Checked ${triggerRegistrations.length} trigger registrations.`;
    } catch (e) {
        throwIfCancelled(signal);
        triggersNote = `Not checked. Trigger registrations could not be read; the System Administrator role is usually needed. ${(e as Error).message}`;
    }

    progress(95, 'Running audit rules...');
    const findings = runAudit(new AuditContext(flows, connectionReferences, request.solution === null, triggerRegistrations, triggersChecked, connectionHealth));
    return {
        snapshotId: crypto.randomUUID(),
        capturedOnUtc: new Date().toISOString(),
        environmentName: request.environmentName,
        environmentUrl: request.environmentUrl,
        organizationId,
        scopeDescription: request.solution ? `Solution: ${request.solution.uniqueName}` : 'All cloud flows',
        solutionId: request.solution?.id ?? null,
        toolVersion: request.toolVersion,
        connectionHealth,
        triggersChecked,
        triggersNote,
        flows,
        connectionReferences,
        triggerRegistrations,
        findings,
    };
}

export interface DashboardRequest {
    solutionId: string | null;
    periodDays: number;
    /** Flows from the latest audit of the same scope, or null. */
    auditedFlows: Flow[] | null;
}

export async function loadDashboard(host: ReadOnlyHost, request: DashboardRequest, signal: AbortSignal, progress: Progress): Promise<Dashboard> {
    progress(10, 'Loading flows...');
    const flows = await q.getFlows(host, request.solutionId, signal);
    const reasons = await q.getSuspensionReasons(host, flows.filter((f) => f.state === 'Suspended').map((f) => f.workflowId), signal);

    const to = new Date();
    const from = new Date(to.getTime() - request.periodDays * 86_400_000);
    const data: Dashboard = {
        refreshed: to,
        from,
        to,
        flows: flows.map((f) => ({
            workflowId: f.workflowId,
            name: f.name,
            state: f.state,
            statusCode: f.statusCode,
            suspensionReason: reasons.get(f.workflowId) ?? null,
            ownerName: f.ownerName,
            ownerIsDisabled: f.ownerIsDisabled,
            modifiedOn: f.modifiedOn,
        })),
        runs: null,
        runNote: '',
        truncated: false,
        silentFlows: [],
        silentNote: '',
    };

    progress(30, 'Reading run history...');
    try {
        const { runs, truncated } = await q.getRuns(host, from, MAX_RUNS, signal, (n) => progress(30 + Math.min(50, Math.round(n / 1000)), `Reading run history... ${n} runs`));
        const statistics = buildStatistics(runs, new Map(flows.map((f) => [f.workflowId, f.name])), from, to);
        if (statistics.total > 0) {
            data.runs = statistics;
            data.truncated = truncated;
            data.runNote = truncated
                ? `Only ${MAX_RUNS.toLocaleString('en-US')} runs were read, so counts are a lower bound. Choose a shorter period for exact numbers.`
                : 'Run history of solution flows, from the Dataverse FlowRun table.';
        } else {
            const retention = await q.getRunRetentionSeconds(host);
            data.runNote =
                retention === 0
                    ? 'Run history in Dataverse (FlowRun) is turned off for this environment, so failures cannot be shown.'
                    : 'No runs found in the Dataverse FlowRun table for this scope and period. Only solution flows are recorded, and you need read access to FlowRun.';
        }
    } catch (e) {
        throwIfCancelled(signal);
        data.runNote = `Run history could not be read from the Dataverse FlowRun table. ${(e as Error).message}`;
    }

    progress(85, 'Checking for flows that are On but not triggering...');
    const silent = await detectSilentFlows(data, request.auditedFlows, q.rowCounter(host, signal));
    throwIfCancelled(signal);
    data.silentFlows = silent.flows;
    data.silentNote = silent.note;
    return data;
}
