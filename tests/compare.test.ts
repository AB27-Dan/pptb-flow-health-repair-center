import { describe, expect, it } from 'vitest';
import { compareSnapshots, compareWarnings, readSnapshot } from '../src/core/compare';
import { healthOf, NOT_CHECKED, parseConnections } from '../src/core/health';
import { createPlan, planRebind, preflight, rebindCandidates, type RepairGateway } from '../src/core/repair';
import { differencesCsv, snapshotJson } from '../src/core/report';
import { runAudit } from '../src/core/audit';
import { AuditContext } from '../src/core/rules';
import { readConnectionHealth } from '../src/dataverse/connections';
import type { ConnectionReference, Flow } from '../src/core/models';
import { flow, reference, snapshot, uses } from './helpers';

const env = (flows: Flow[], references: ConnectionReference[] = [], name = 'DEV') => ({ ...snapshot(flows, []), environmentName: name, organizationId: name, connectionReferences: references });
const list = (...args: Parameters<typeof compareSnapshots>) => compareSnapshots(...args).map((d) => [d.name, d.kind, d.property, d.severity]);

describe('comparing environments', () => {
    it('finds nothing between equal environments, even with other connection ids', () => {
        const f = flow({ references: [uses('A')] });
        expect(list(env([f], [reference('a', { connectionId: 'x' })]), env([{ ...f, references: [uses('a')] }], [reference('A', { connectionId: 'y' })]))).toEqual([]);
    });
    it('finds missing, extra and changed flows', () => {
        const [gone, off, refs] = [flow({ name: 'Gone' }), flow({ name: 'Off' }), flow({ name: 'Refs', references: [uses('a')] })];
        const current = [{ ...off, state: 'Off' as const }, { ...refs, references: [uses('b')], isManaged: true }, flow({ name: 'Extra' })];
        expect(list(env([gone, off, refs]), env(current))).toEqual([
            ['Refs', 'Changed', 'Connection references', 'High'],
            ['Gone', 'Only in baseline', '', 'Warning'],
            ['Off', 'Changed', 'State', 'Warning'],
            ['Extra', 'Only here', '', 'Info'],
            ['Refs', 'Changed', 'Managed', 'Info'],
        ]);
    });
    it('matches by id before name, so equal names do not mix up flows', () => {
        const [first, second] = [flow({ name: 'Same' }), flow({ name: 'Same', state: 'Off' })];
        const recreated = { ...first, workflowId: 'other' };
        expect(list(env([first, second]), env([second, recreated]))).toEqual([]);
    });
    it('does not compare connectors of a flow it could not read', () => {
        const f = flow({ references: [uses('a')] });
        expect(list(env([f]), env([{ ...f, references: [], definitionError: 'bad' }]))).toEqual([[f.name, 'Not compared', 'Definition', 'Unknown']]);
    });
    it('compares connection references and grades by use', () => {
        const base = [reference('used'), reference('unused'), reference('unbound'), reference('sql'), reference('inactive')];
        const current = [reference('unbound', { connectionId: null }), reference('sql', { connectorId: '/apis/shared_sql' }), reference('inactive', { isActive: false }), reference('new')];
        expect(list(env([], base), env([flow({ references: [uses('used'), uses('unbound')] })], current)).filter((d) => d[0] !== 'Handle new notes')).toEqual([
            ['used', 'Only in baseline', '', 'Critical'],
            ['inactive', 'Changed', 'Active', 'High'],
            ['sql', 'Changed', 'Connector', 'High'],
            ['unbound', 'Changed', 'Has a connection', 'High'],
            ['unused', 'Only in baseline', '', 'Warning'],
            ['new', 'Only here', '', 'Info'],
        ]);
    });
    it('warns about different scopes and the same environment', () => {
        expect(compareWarnings(env([], [], 'A'), env([], [], 'B'))).toEqual([]);
        expect(compareWarnings(env([]), { ...env([]), scopeDescription: 'Solution: X' })).toHaveLength(2);
    });
    it('reads its own export and refuses anything else', () => {
        const s = env([flow({ references: [uses('a')] })], [reference('a')]);
        const back = readSnapshot(snapshotJson(s));
        expect(compareSnapshots(back, s)).toEqual([]);
        expect(differencesCsv(back, s, [])).toContain('# Baseline,DEV');
        for (const bad of ['', 'x', '[]', '{}', '{"SnapshotId":"1"}', JSON.stringify({ ...s, flows: [{ name: 'x' }] }), JSON.stringify({ ...s, connectionReferences: [null] })]) expect(() => readSnapshot(bad)).toThrow('not an audit snapshot');
    });
});

const connection = (name: string, statuses?: unknown, extra: object = {}) => ({ name, properties: { displayName: `Name ${name}`, apiId: '/providers/x/apis/shared_office365', statuses, ...extra } });
const HEALTH = parseConnections({
    value: [connection('good', [{ status: 'Connected' }]), connection('bad', [{ status: 'Error', error: { code: 'Unauthorized', message: 'Sign in again' } }], { connectionParameters: { secret: 'hidden' } }), connection('silent')],
});

describe('connection sign-in', () => {
    it('reads statuses and keeps nothing else', () => {
        expect(['GOOD', 'bad', 'silent', 'missing'].map((id) => healthOf(HEALTH, id))).toEqual(['Connected', 'Error', 'NoStatus', 'NotVisible']);
        expect(JSON.stringify(HEALTH)).not.toContain('hidden');
        expect(HEALTH.note).toContain('Checked 2 of 3');
    });
    it('is not checked when the service returns no statuses, as in the documented format', () => {
        const documented = parseConnections({ value: [connection('a')] });
        expect(healthOf(documented, 'a')).toBe('NotChecked');
        expect(documented.note).toContain('without a sign-in status');
        expect(parseConnections('nonsense').connections).toBeNull();
    });
    it('FHRC004 and FHRC010, and silence when nothing was checked', () => {
        const refs = [reference('ok', { connectionId: 'good' }), reference('broken', { connectionId: 'bad' }), reference('hidden', { connectionId: 'missing' })];
        const flows = [flow({ references: refs.map((r) => uses(r.logicalName)) })];
        const rules = (health = HEALTH) => runAudit(new AuditContext(flows, refs, true, [], false, health)).map((f) => [f.ruleId, f.referenceName, f.severity]);
        expect(rules()).toEqual([
            ['FHRC004', 'broken', 'Critical'],
            ['FHRC010', 'hidden', 'Unknown'],
        ]);
        expect(rules(NOT_CHECKED)).toEqual([]);
    });
    it('offers working connections first, and preflight uses the status', async () => {
        const target = reference('target', { connectionId: null });
        const s = { ...snapshot([], []), connectionHealth: HEALTH, connectionReferences: [target, reference('b', { connectionId: 'bad' })] };
        const candidates = rebindCandidates(s, target);
        expect(candidates.map((c) => [c.connectionId, c.health])).toEqual([
            ['good', 'Connected'],
            ['silent', 'NoStatus'],
            ['bad', 'Error'],
        ]);
        const gateway = { organizationId: async () => 'org-1', currentUser: async () => { throw new Error(); }, reference: async () => ({ connectorId: target.connectorId, connectionId: '', isActive: true }), canWrite: async () => true } as unknown as RepairGateway;
        const statuses = [];
        for (const c of candidates) {
            const plan = createPlan(s, [planRebind(s, target, c)]);
            await preflight(plan, s, gateway, new AbortController().signal);
            statuses.push(plan.items[0].status);
        }
        expect(statuses).toEqual(['Ready', 'NeedsReview', 'Blocked']);
    });
    it('only calls the API when it is enabled, and survives a refusal', async () => {
        const base = { id: '1', name: 'x', url: 'u', environment: 'Dev' as const };
        const calls: string[] = [];
        const api = (answer: () => Promise<unknown>) => ({ Connectivity: { Get: (path: string) => (calls.push(path), answer()) } }) as unknown as PowerPlatformAPI.API;
        expect(await readConnectionHealth(base, 'e', api(async () => ({})))).toBe(NOT_CHECKED);
        expect(calls).toEqual([]);
        const on = { ...base, enabledForPowerPlatformAPI: true };
        expect((await readConnectionHealth(on, 'env-1', api(async () => ({ value: [] })))).connections).toEqual([]);
        expect(calls).toEqual(['environments/env-1/connections?api-version=2024-10-01']);
        expect((await readConnectionHealth(on, 'e', api(async () => { throw new Error('403'); }))).note).toContain('403');
        expect((await readConnectionHealth(on, null, api(async () => ({})))).connections).toBeNull();
    });
});
