import { explainError } from './errors';
import { SEVERITY_RANK, type AuditSnapshot, type Dashboard, type DashboardFlow, type Finding, type FlowRunSummary, type FlowState, type SilentFlow } from './models';
import { describeSilent } from './silent';

export type AttentionLevel = 'Warning' | 'High' | 'Critical';
const RANK: Record<AttentionLevel, number> = { Warning: 1, High: 2, Critical: 3 };

interface Problem {
    level: AttentionLevel;
    problem: string;
    explanation: string;
    whatToDo: string;
    evidence: string;
}
export interface AttentionItem extends Problem {
    workflowId: string;
    flowName: string;
    state: FlowState;
    runs: number;
    failedRuns: number;
    lastFailure: Date | null;
    otherProblems: string[];
}

const CONNECTION_RULES = new Set(['FHRC001', 'FHRC002', 'FHRC003', 'FHRC004', 'FHRC014']);
const TRIGGER_RULES = new Set(['FHRC016', 'FHRC017', 'FHRC018', 'FHRC021']);
const TURN_ON_DLP = 'Check the data policies in the Power Platform admin center, or remove the blocked connector from the flow, then turn it on.';

const groupBy = <T>(items: T[], key: (item: T) => string | null): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const item of items) {
        const k = key(item);
        if (k) map.set(k, [...(map.get(k) ?? []), item]);
    }
    return map;
};
const worst = (findings: Finding[], rules: Set<string>): Finding | undefined =>
    findings.filter((f) => rules.has(f.ruleId)).sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])[0];

/** One row per flow that needs someone to look at it, showing its most serious problem in plain language. */
export function buildAttention(data: Dashboard, audit: AuditSnapshot | null): AttentionItem[] {
    const runs = new Map((data.runs?.perFlow ?? []).map((p) => [p.workflowId, p]));
    const silent = new Map(data.silentFlows.map((s) => [s.workflowId, s]));
    const findings = groupBy(audit?.findings ?? [], (f) => f.workflowId);

    const items: AttentionItem[] = [];
    for (const flow of data.flows) {
        const summary = runs.get(flow.workflowId);
        const own = findings.get(flow.workflowId) ?? [];
        const problems = [
            suspended(flow),
            failing(flow, summary),
            connection(flow, worst(own, CONNECTION_RULES)),
            notTriggering(
                flow,
                worst(own.filter((f) => SEVERITY_RANK[f.severity] >= SEVERITY_RANK.High), TRIGGER_RULES),
                silent.get(flow.workflowId),
            ),
            disabledOwner(flow),
        ]
            .filter((p): p is Problem => p !== null)
            .sort((a, b) => RANK[b.level] - RANK[a.level]);
        if (problems.length === 0) continue;
        items.push({
            ...problems[0],
            workflowId: flow.workflowId,
            flowName: flow.name,
            state: flow.state,
            runs: summary?.runs ?? 0,
            failedRuns: summary?.failed ?? 0,
            lastFailure: summary?.lastFailure ?? null,
            otherProblems: problems.slice(1).map((p) => p.problem),
        });
    }
    return items.sort((a, b) => RANK[b.level] - RANK[a.level] || b.failedRuns - a.failedRuns || a.flowName.localeCompare(b.flowName));
}

function suspended(flow: DashboardFlow): Problem | null {
    if (flow.state !== 'Suspended') return null;
    const evidence = flow.suspensionReason ?? '';
    // statuscode 3 = CompanyDLPViolation
    if (flow.statusCode === 3) {
        return {
            level: 'Critical',
            problem: 'Suspended by a data policy (DLP)',
            explanation: "An admin data policy blocks a connector (or a combination of connectors) this flow uses. It won't run until the policy or the flow changes.",
            whatToDo: TURN_ON_DLP,
            evidence,
        };
    }
    return {
        level: 'Critical',
        problem: 'Suspended by Power Automate',
        explanation: 'Power Automate stopped this flow automatically, usually after repeated failures, 14 days of throttling, or a licence problem.',
        whatToDo: 'Open the flow, fix the cause shown in its details or last failed run, then turn it on.',
        evidence,
    };
}

function failing(flow: DashboardFlow, runs: FlowRunSummary | undefined): Problem | null {
    if (!runs || runs.failed === 0) return null;
    const error = explainError(runs.lastErrorCode, runs.lastErrorMessage);
    const title = error.title.toLowerCase();
    const evidence = `${runs.failed} of ${runs.runs} runs failed` + (error.detail ? `. Last error: ${error.detail}` : '');
    if (flow.state === 'Off') {
        return {
            level: 'High',
            problem: 'Turned off after failures',
            explanation: `This flow was failing and is now off. Power Automate turns off flows that keep failing for 14 days; someone may also have turned it off. Last error: ${title}.`,
            whatToDo: `${error.whatToDo} Then turn the flow on.`,
            evidence,
        };
    }
    if (runs.lastOutcome !== 'Failed') {
        return {
            level: 'Warning',
            problem: 'Failed recently (not on the latest run)',
            explanation: `Some runs failed, but the latest run did not. Last error: ${title}.`,
            whatToDo: error.whatToDo,
            evidence,
        };
    }
    const mostly = runs.failed * 2 >= runs.runs;
    return {
        level: mostly || error.isConnectionProblem ? 'Critical' : 'High',
        problem: `Failing: ${title}`,
        explanation: error.explanation + (mostly ? ' Most runs fail; if this continues for 14 days Power Automate turns the flow off.' : ''),
        whatToDo: error.whatToDo,
        evidence,
    };
}

function connection(flow: DashboardFlow, finding: Finding | undefined): Problem | null {
    if (!finding) return null;
    const on = flow.state === 'On';
    return {
        level: on ? 'Critical' : 'High',
        problem: `Connection problem: ${finding.title.toLowerCase()}`,
        explanation: finding.description + (on ? '' : ' The flow is not on, but it will fail when it is turned on.'),
        whatToDo: finding.recommendedAction,
        evidence: `${finding.ruleId} (${finding.referenceName})`,
    };
}

/** When a silent flow also has a trigger finding, they become one item: the symptom plus its likely cause. */
function notTriggering(flow: DashboardFlow, cause: Finding | undefined, silent: SilentFlow | undefined): Problem | null {
    if (flow.state !== 'On' || (!cause && !silent)) return null;
    if (!cause) {
        const symptom = describeSilent(silent!);
        return {
            level: silent!.approximate ? 'Warning' : 'High',
            problem: 'On, but not triggering',
            explanation: `${symptom} The flow is On but Dataverse isn't starting it. Check its registration owner (Triggers tab), trigger conditions and row filter.`,
            whatToDo: 'If the trigger registration looks fine, turn the flow off and on as an active, licensed account and test with a new row.',
            evidence: symptom,
        };
    }
    const evidence = `${cause.ruleId}: ` + Object.entries(cause.evidence).map(([k, v]) => `${k} = ${v}`).join('; ');
    return {
        level: silent || cause.severity === 'Critical' ? 'Critical' : 'High',
        problem: silent ? `Not triggering: ${cause.title.toLowerCase()}` : cause.title,
        explanation: silent ? `${describeSilent(silent)} Likely cause: ${cause.description}` : cause.description,
        whatToDo: cause.recommendedAction,
        evidence,
    };
}

function disabledOwner(flow: DashboardFlow): Problem | null {
    if (flow.ownerIsDisabled !== true || flow.state !== 'On') return null;
    return {
        level: 'Warning',
        problem: 'Owner account is disabled',
        explanation: `The owner (${flow.ownerName}) is disabled, typically because they left. The flow can stop when their licence or connections are removed.`,
        whatToDo: 'Change the owner to a service account or application user and check its connections.',
        evidence: 'Owner disabled',
    };
}
