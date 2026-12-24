import { describe, expect, it, test } from 'vitest';
import { buildAttention } from '../src/core/attention';
import { explainError } from '../src/core/errors';
import { csvCell, findingsCsv, snapshotJson } from '../src/core/report';
import { describeSilent, detectSilentFlows, type RowCounter } from '../src/core/silent';
import { buildStatistics, normalizeStatus, successRate } from '../src/core/stats';
import { filterFindings, verdict } from '../src/ui/views';
import { dashboard, daysAgo, findings, flow, reference, registration, snapshot, triggerFlow, uses } from './helpers';

describe('error explanations', () => {
    it('unwraps nested JSON and uses the inner code', () => {
        const message = JSON.stringify({ code: 'ActionFailed', message: JSON.stringify({ error: { code: 'Unauthorized', message: 'The token\n has expired' } }) });
        expect(explainError('ActionFailed', message)).toMatchObject({ title: 'Sign-in expired', detail: 'The token has expired', isConnectionProblem: true });
    });
    test.each([
        ['InvalidConnection', null, 'Connection problem'],
        [null, 'Status code 403: the user does not have permission', 'No permission'],
        [null, 'Rate limit is exceeded (429). Try again later.', 'Throttled (too many requests)'],
        ['WorkflowRunActionRepetitionQuotaExceeded', null, 'Loop limit reached'],
        ['ActionTimedOut', null, 'Timed out'],
        [null, 'Resource not found (404)', 'Item not found'],
        ['ExpressionEvaluationFailed', null, 'Expression error'],
        ['DirectApiAuthorizationRequired', null, 'Licence problem'],
        ['ActionFailed', 'An action failed. No dependent actions succeeded.', 'A step failed'],
        [null, 'Something completely unexpected', 'Run failed'],
        [null, null, 'Run failed'],
    ])('%s / %s -> %s', (code, message, title) => expect(explainError(code, message).title).toBe(title));
});

describe('run statistics', () => {
    test.each([
        ['Succeeded', 'Succeeded'],
        ['Success', 'Succeeded'],
        ['Failed', 'Failed'],
        ['TimedOut', 'Failed'],
        ['Canceled', 'Cancelled'],
        ['Running', 'Running'],
        [null, 'Other'],
    ])('status %s is %s', (status, outcome) => expect(normalizeStatus(status)).toBe(outcome));

    it('counts outcomes, ignores other scopes and older runs, and keeps empty days', () => {
        const run = (workflowId: string, days: number, status: string) => ({ workflowId, runName: null, start: daysAgo(days), status, errorCode: null, errorMessage: 'x'.repeat(700) });
        const runs = [run('a', 1, 'Failed'), run('a', 2, 'Succeeded'), run('a', 3, 'Cancelled'), run('other', 1, 'Failed'), run('a', 9, 'Failed')];
        const stats = buildStatistics(runs, new Map([['a', 'Flow A']]), daysAgo(7), new Date());
        expect(stats).toMatchObject({ total: 3, failed: 1, succeeded: 1, cancelled: 1, other: 0, hourly: false });
        expect(stats.buckets).toHaveLength(8);
        expect(stats.buckets.reduce((n, b) => n + b.failed + b.succeeded + b.cancelled, 0)).toBe(3);
        expect(stats.perFlow[0]).toMatchObject({ flowName: 'Flow A', lastOutcome: 'Failed' });
        expect(stats.recentFailures[0].errorMessage).toHaveLength(603);
        expect(successRate(stats)).toBe(0.5);
    });
    it('uses hours for a one-day period', () => {
        const stats = buildStatistics([], new Map(), daysAgo(1), new Date());
        expect(stats.hourly).toBe(true);
        expect(stats.buckets.length).toBeGreaterThanOrEqual(24);
        expect(successRate(stats)).toBeNull();
    });
});

describe('needs attention', () => {
    const attention = (...args: Parameters<typeof dashboard>) => buildAttention(dashboard(...args), null);

    it('leaves out healthy flows', () => expect(attention(flow(), { statuses: ['Succeeded'] })).toEqual([]));
    it('names a data policy suspension', () => {
        expect(attention(flow({ state: 'Suspended', statusCode: 3 }))[0]).toMatchObject({ level: 'Critical', problem: 'Suspended by a data policy (DLP)' });
        expect(attention(flow({ state: 'Suspended' }))[0].problem).toBe('Suspended by Power Automate');
    });
    it('grades failures by how recent and frequent they are', () => {
        expect(attention(flow(), { statuses: ['Failed', 'Failed'], code: 'NotFound' })[0]).toMatchObject({ level: 'Critical', failedRuns: 2 });
        expect(attention(flow(), { statuses: ['Succeeded', 'Succeeded', 'Failed'], code: 'NotFound' })[0].level).toBe('High');
        expect(attention(flow(), { statuses: ['Failed', 'Succeeded'], code: 'NotFound' })[0].level).toBe('Warning');
    });
    it('flags a flow that failed and is now off', () => {
        expect(attention(flow({ state: 'Off' }), { statuses: ['Failed'] })[0]).toMatchObject({ level: 'High', problem: 'Turned off after failures' });
    });
    it('shows one row per flow and keeps the other problems', () => {
        const f = flow({ references: [uses('a')], ownerIsDisabled: true });
        const items = buildAttention(dashboard(f), snapshot([f], findings([f], [reference('a', { connectionId: null })])));
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ level: 'Critical', otherProblems: ['Owner account is disabled'] });
        expect(items[0].problem).toContain('Connection problem');
    });
    it('never calls an environment healthy without complete run history', () => {
        const data = dashboard(flow(), { statuses: ['Succeeded'] });
        expect(verdict(data, []).level).toBe('OK');
        expect(verdict({ ...data, runs: null }, []).level).toBe('Unknown');
        expect(verdict({ ...data, truncated: true }, []).level).toBe('Unknown');
    });
});

describe('flows that are On but not triggering', () => {
    const count = (rows: number): RowCounter => async () => ({ rows, atLeast: false });

    it('finds a silent flow and describes it', async () => {
        const f = triggerFlow();
        const { flows } = await detectSilentFlows(dashboard(f), [f], count(312));
        expect(flows[0]).toMatchObject({ rows: 312, rowKind: 'new', approximate: false });
        expect(describeSilent(flows[0])).toContain('312 new row(s)');
    });
    it('skips flows with runs, quiet tables, delete triggers and flows outside solutions', async () => {
        const f = triggerFlow();
        expect((await detectSilentFlows(dashboard(f, { statuses: ['Succeeded'] }), [f], count(5))).flows).toEqual([]);
        expect((await detectSilentFlows(dashboard(f), [f], count(0))).flows).toEqual([]);
        const never: RowCounter = () => { throw new Error('must not count'); };
        for (const other of [triggerFlow({}, 2), triggerFlow({ solutions: [] }), triggerFlow({ modifiedOn: new Date() })]) {
            expect((await detectSilentFlows(dashboard(other), [other], never)).flows).toEqual([]);
        }
    });
    it('counts from the last change of the flow', async () => {
        const f = triggerFlow({ modifiedOn: daysAgo(2) }, 3);
        expect((await detectSilentFlows(dashboard(f), [f], count(4))).flows[0]).toMatchObject({ since: f.modifiedOn, rowKind: 'new or changed' });
    });
    it('explains why the check did not run', async () => {
        const f = triggerFlow();
        expect((await detectSilentFlows(dashboard(f), null, count(1))).note).toContain('run an audit');
        expect((await detectSilentFlows({ ...dashboard(f), runs: null }, [f], count(1))).note).toContain('FlowRun');
        expect((await detectSilentFlows({ ...dashboard(f), truncated: true }, [f], count(1))).flows).toEqual([]);
        expect((await detectSilentFlows(dashboard(f), [f], async () => null)).note).toContain('1 could not be checked');
    });
    it('merges symptom and cause into one Critical item', async () => {
        const f = triggerFlow();
        const audit = snapshot([f], findings([f], [], [registration(f, { ownerIsLicensed: false, ownerAccessMode: 1 })]));
        const data = dashboard(f);
        data.silentFlows = (await detectSilentFlows(data, [f], count(12))).flows;
        expect(buildAttention(data, null)[0]).toMatchObject({ level: 'High', problem: 'On, but not triggering' });
        const items = buildAttention(data, audit);
        expect(items).toHaveLength(1);
        expect(items[0].level).toBe('Critical');
        expect(items[0].problem).toMatch(/^Not triggering:/);
        expect(items[0].explanation).toContain('Trigger Owner');
    });
});

it('filters findings by severity and flow', () => {
    const [on, off] = [flow({ ownerIsDisabled: true }), flow({ state: 'Off', isManaged: true })];
    const s = snapshot([on, off], findings([on, off], [reference('unused')]));
    const ids = (...args: [number, Parameters<typeof filterFindings>[2]]) => filterFindings(s, ...args).map((f) => f.ruleId).sort();
    expect(ids(0, 'all')).toEqual(['FHRC005', 'FHRC006', 'FHRC008']);
    expect(ids(2, 'all')).toEqual(['FHRC006']);
    expect(ids(0, 'on')).toEqual(['FHRC006']);
    expect(ids(0, 'unmanaged')).toEqual(['FHRC006']);
    expect(ids(0, 'managed')).toEqual(['FHRC005']);
});

describe('reports', () => {
    it('quotes cells and blocks spreadsheet formulas', () => {
        expect(csvCell('=1+1')).toBe("'=1+1");
        expect(csvCell('a,"b"')).toBe('"a,""b"""');
        expect(csvCell('-x, y')).toBe('"\'-x, y"');
        expect(csvCell(null)).toBe('');
    });
    it('writes findings with their context', () => {
        const f = flow({ name: '=Evil', references: [uses('gone')] });
        const s = snapshot([f], findings([f]));
        expect(findingsCsv(s)).toContain("FHRC001,Missing connection reference,'=Evil");
        expect(JSON.parse(snapshotJson(s)).findings).toHaveLength(1);
    });
});
