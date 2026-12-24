import { firesOnCreate, firesOnUpdate, type Dashboard, type Flow, type SilentFlow } from './models';

export interface RowCount {
    rows: number;
    /** The count hit the platform's aggregate limit, so it is a lower bound. */
    atLeast: boolean;
}
/** Returns null when the table can't be counted. */
export type RowCounter = (table: string, includeChanges: boolean, since: Date) => Promise<RowCount | null>;

const MINIMUM_OBSERVATION = 2 * 3_600_000;
const MAX_QUERIES = 40;

/** Finds flows that are On and had no runs while the table they watch got new or changed rows. */
export async function detectSilentFlows(data: Dashboard, audited: Flow[] | null, countRows: RowCounter): Promise<{ flows: SilentFlow[]; note: string }> {
    if (!audited) return { flows: [], note: "Not-triggering check: run an audit of this scope first (it reads each flow's trigger)." };
    if (!data.runs) return { flows: [], note: 'Not-triggering check skipped: it needs run history from the Dataverse FlowRun table.' };
    if (data.truncated) return { flows: [], note: 'Not-triggering check skipped: not every run was read. Choose a shorter period.' };

    const live = new Map(data.flows.map((f) => [f.workflowId, f]));
    const withRuns = new Set(data.runs.perFlow.map((p) => p.workflowId));
    const cache = new Map<string, RowCount | null>();
    const found: SilentFlow[] = [];
    let checked = 0;
    let unknown = 0;

    for (const candidate of audited) {
        const { trigger, workflowId } = candidate;
        const flow = live.get(workflowId);
        // Run history in Dataverse only covers solution flows.
        if (!trigger || candidate.solutions.length === 0 || flow?.state !== 'On' || withRuns.has(workflowId)) continue;
        const onUpdate = firesOnUpdate(trigger.message);
        if (!onUpdate && !firesOnCreate(trigger.message)) continue; // Deleted rows can't be counted.

        const since = flow.modifiedOn && flow.modifiedOn > data.from ? flow.modifiedOn : data.from;
        if (data.to.getTime() - since.getTime() < MINIMUM_OBSERVATION) continue;

        const key = `${trigger.tableName.toLowerCase()}|${onUpdate}|${since.getTime()}`;
        if (!cache.has(key)) {
            if (cache.size >= MAX_QUERIES) {
                unknown++;
                continue;
            }
            cache.set(key, await countRows(trigger.tableName, onUpdate, since));
        }
        const count = cache.get(key);
        if (!count) {
            unknown++;
            continue;
        }
        checked++;
        if (count.rows <= 0) continue;
        found.push({
            workflowId,
            tableName: trigger.tableName,
            since,
            rows: count.rows,
            atLeast: count.atLeast,
            rowKind: onUpdate ? 'new or changed' : 'new',
            approximate: !!trigger.filterExpression || !!trigger.filteringAttributes || candidate.triggerConditions.length > 0 || (trigger.scope !== null && trigger.scope !== 4),
        });
    }
    const missed = unknown > 0 ? ` ${unknown} could not be checked.` : '';
    return { flows: found, note: `Not-triggering check: ${checked} On flow(s) without runs compared with their table; ${found.length} look silent.${missed}` };
}

export function describeSilent(s: SilentFlow): string {
    const since = s.since.toISOString().slice(0, 16).replace('T', ' ');
    const approximate = s.approximate ? " (counted without the flow's filters, scope or trigger conditions)" : '';
    return `No runs since ${since} UTC, while ${s.atLeast ? 'at least ' : ''}${s.rows.toLocaleString('en-US')} ${s.rowKind} row(s) appeared in table '${s.tableName}'${approximate}.`;
}
