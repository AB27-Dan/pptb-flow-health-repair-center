import type { FlowRunSummary, RunBucket, RunOutcome, RunRecord, RunStatistics } from './models';

const RECENT_FAILURES = 50;
const MAX_MESSAGE = 600;
const HOUR = 3_600_000;

export function normalizeStatus(status: string | null): RunOutcome {
    const s = status?.trim().toLowerCase() ?? '';
    if (s.startsWith('succe')) return 'Succeeded';
    if (s.startsWith('fail') || s === 'timedout') return 'Failed';
    if (s.startsWith('cancel') || s.startsWith('abort')) return 'Cancelled';
    if (s.startsWith('run') || s.startsWith('wait')) return 'Running';
    return 'Other';
}

/** Runs of flows that are not in `flowNames` are ignored: they are outside the chosen scope. */
export function buildStatistics(runs: RunRecord[], flowNames: Map<string, string>, from: Date, to: Date): RunStatistics {
    const selected = runs
        .filter((r): r is RunRecord & { start: Date; workflowId: string } => !!r.start && r.start >= from && r.start <= to && !!r.workflowId && flowNames.has(r.workflowId))
        .map((run) => ({ run, outcome: normalizeStatus(run.status) }))
        .sort((a, b) => b.run.start.getTime() - a.run.start.getTime());
    const count = (outcome: RunOutcome, list = selected): number => list.filter((r) => r.outcome === outcome).length;

    // Local days (hours for short periods), including empty ones, so the time axis is honest.
    const hourly = to.getTime() - from.getTime() <= 36 * HOUR;
    const floor = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate(), hourly ? d.getHours() : 0);
    const buckets: RunBucket[] = [];
    const byTime = new Map<number, RunBucket>();
    for (let t = floor(from); t <= to; t = hourly ? new Date(t.getTime() + HOUR) : new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
        const bucket = { start: t, succeeded: 0, failed: 0, cancelled: 0, other: 0 };
        buckets.push(bucket);
        byTime.set(t.getTime(), bucket);
    }
    const byFlow = new Map<string, typeof selected>();
    for (const item of selected) {
        const bucket = byTime.get(floor(item.run.start).getTime());
        if (bucket) {
            if (item.outcome === 'Succeeded') bucket.succeeded++;
            else if (item.outcome === 'Failed') bucket.failed++;
            else if (item.outcome === 'Cancelled') bucket.cancelled++;
            else bucket.other++;
        }
        const list = byFlow.get(item.run.workflowId);
        if (list) list.push(item);
        else byFlow.set(item.run.workflowId, [item]);
    }

    const perFlow: FlowRunSummary[] = [...byFlow].map(([workflowId, list]) => {
        const last = list.find((r) => r.outcome === 'Failed')?.run;
        return {
            workflowId,
            flowName: flowNames.get(workflowId)!,
            runs: list.length,
            succeeded: count('Succeeded', list),
            failed: count('Failed', list),
            cancelled: count('Cancelled', list),
            lastOutcome: list[0].outcome,
            lastFailure: last?.start ?? null,
            lastErrorCode: last?.errorCode ?? null,
            lastErrorMessage: trimMessage(last?.errorMessage ?? null),
        };
    });
    perFlow.sort((a, b) => b.failed - a.failed || a.flowName.localeCompare(b.flowName));

    const [succeeded, failed, cancelled] = [count('Succeeded'), count('Failed'), count('Cancelled')];
    return {
        total: selected.length,
        succeeded,
        failed,
        cancelled,
        other: selected.length - succeeded - failed - cancelled,
        hourly,
        buckets,
        perFlow,
        recentFailures: selected
            .filter((r) => r.outcome === 'Failed')
            .slice(0, RECENT_FAILURES)
            .map(({ run }) => ({
                workflowId: run.workflowId,
                flowName: flowNames.get(run.workflowId)!,
                runName: run.runName,
                start: run.start,
                errorCode: run.errorCode,
                errorMessage: trimMessage(run.errorMessage),
            })),
    };
}

/** Succeeded / (succeeded + failed). Null when nothing finished. */
export const successRate = (s: RunStatistics): number | null => (s.succeeded + s.failed === 0 ? null : s.succeeded / (s.succeeded + s.failed));

// Keeps line breaks out but leaves JSON intact enough for unwrapError when it is short.
function trimMessage(message: string | null): string | null {
    if (!message) return message;
    const single = message.replace(/[\r\n]+/g, ' ').trim();
    return single.length <= MAX_MESSAGE ? single : single.slice(0, MAX_MESSAGE) + '...';
}
