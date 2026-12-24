import { describe, expect, it, vi } from 'vitest';
import type { AuditSnapshot, Flow, FlowState } from '../src/core/models';
import { createPlan, decide, execute, planFlowStates, planRebind, planRollback, preflight, rebindCandidates, type RepairGateway, type RepairItem, type RepairPlan } from '../src/core/repair';
import { executionCsv } from '../src/core/report';
import { dataverseGateway } from '../src/dataverse/gateway';
import { findings, flow, guid, reference, snapshot, triggerFlow, uses } from './helpers';

const live = (): AbortSignal => new AbortController().signal;
const USER = { ownerId: 'u', ownerName: 'Me', ownerIsDisabled: false, ownerIsLicensed: true, ownerAccessMode: 0, ownerIsApplicationUser: false };

/** In-memory environment that counts writes. */
function fake(audit: AuditSnapshot) {
    const states = new Map<string, FlowState>(audit.flows.map((f) => [f.workflowId, f.state]));
    const connections = new Map(audit.connectionReferences.map((r) => [r.id, r.connectionId ?? '']));
    const writes: string[] = [];
    const gateway = {
        organizationId: vi.fn(async () => 'org-1'),
        currentUser: vi.fn(async () => ({ ...USER })),
        reference: vi.fn(async (id: string) => (connections.has(id) ? { connectorId: audit.connectionReferences.find((r) => r.id === id)!.connectorId, connectionId: connections.get(id)!, isActive: true } : null)),
        flow: vi.fn(async (id: string) => (states.has(id) ? { state: states.get(id)! } : null)),
        canWrite: vi.fn(async () => true),
        bindReference: vi.fn(async (id: string, c: string) => void (writes.push(id), connections.set(id, c))),
        setFlowState: vi.fn(async (id: string, s: 'On' | 'Off') => void (writes.push(id), states.set(id, s))),
    } satisfies RepairGateway;
    return { gateway, states, connections, writes };
}
const audited = (flows: Flow[], references = [reference('unused')]): AuditSnapshot => ({ ...snapshot(flows, findings(flows, references)), connectionReferences: references });
const options = (signal = live()) => ({ toolVersion: 'test', signal, wait: async () => undefined });
const all = (plan: RepairPlan): Set<string> => new Set(plan.items.map((i) => i.id));
const outcome = (item: RepairItem, name: string) => item.checks.find((c) => c.name === name)?.outcome;

async function ready(flows: Flow[], desired: 'On' | 'Off' = 'Off') {
    const audit = audited(flows);
    const env = fake(audit);
    const plan = createPlan(audit, planFlowStates(audit, flows, desired));
    await preflight(plan, audit, env.gateway, live());
    return { audit, plan, ...env };
}

describe('planning', () => {
    it('turns children on first and parents off first, leaving out flows already in that state', () => {
        const child = flow({ name: 'Child', state: 'Off' });
        const middle = flow({ name: 'Middle', state: 'On', childFlowIds: [child.workflowId] });
        const parent = flow({ name: 'Parent', state: 'Off', childFlowIds: [middle.workflowId] });
        const names = (flows: Flow[], desired: 'On' | 'Off') => planFlowStates(audited(flows), flows, desired).map((i) => i.targetName);
        expect(names([parent, middle, child], 'On')).toEqual(['Child', 'Parent']);
        const on = [child, middle, parent].map((f) => ({ ...f, state: 'On' as const }));
        expect(names(on, 'Off')).toEqual(['Parent', 'Middle', 'Child']);
    });
    it('survives flows that call each other', () => {
        const [a, b] = [flow({ state: 'Off' }), flow({ state: 'Off' })];
        a.childFlowIds = [b.workflowId];
        b.childFlowIds = [a.workflowId];
        expect(planFlowStates(audited([a, b]), [a, b], 'On')).toHaveLength(2);
    });
    it('offers other connections of the same connector', () => {
        const target = reference('target', { connectionId: 'broken' });
        const refs = [target, reference('a', { connectionId: 'good' }), reference('b', { connectionId: 'GOOD' }), reference('c', { connectionId: 'broken' }), reference('d', { connectionId: 'sql', connectorId: '/apis/shared_sql' }), reference('e', { connectionId: null })];
        expect(rebindCandidates(audited([], refs), target)).toEqual([{ connectionId: 'good', displayName: null, usedBy: ['a', 'b'], health: 'NotChecked' }]);
    });
});

describe('preflight', () => {
    it('never writes', async () => {
        const { plan, writes } = await ready([flow()]);
        expect(plan.items[0].status).toBe('Ready');
        expect(writes).toEqual([]);
    });
    it.each([
        ['another environment', (g: ReturnType<typeof fake>['gateway']) => g.organizationId.mockResolvedValue('org-2')],
        ['a changed state', (g: ReturnType<typeof fake>['gateway']) => g.flow.mockResolvedValue({ state: 'Off' })],
        ['a deleted flow', (g: ReturnType<typeof fake>['gateway']) => g.flow.mockResolvedValue(null)],
        ['no write access', (g: ReturnType<typeof fake>['gateway']) => g.canWrite.mockResolvedValue(false)],
    ])('blocks on %s', async (_, arrange) => {
        const f = flow();
        const audit = audited([f]);
        const { gateway } = fake(audit);
        arrange(gateway);
        const plan = createPlan(audit, planFlowStates(audit, [f], 'Off'));
        await preflight(plan, audit, gateway, live());
        expect(plan.items[0].status).toBe('Blocked');
    });
    it('needs review when access or environment can not be read', async () => {
        const f = flow();
        const audit = audited([f]);
        const { gateway } = fake(audit);
        gateway.canWrite.mockRejectedValue(new Error('x'));
        const plan = createPlan(audit, planFlowStates(audit, [f], 'Off'));
        await preflight(plan, audit, gateway, live());
        expect(plan.items[0].status).toBe('NeedsReview');
    });
    it('blocks turning on a flow with a serious finding', async () => {
        const { plan } = await ready([flow({ state: 'Off', references: [uses('gone')] })], 'On');
        expect(plan.items[0].status).toBe('Blocked');
        expect(outcome(plan.items[0], 'Audit findings')).toBe('Failed');
    });
    it('warns when the trigger would belong to an unlicensed or administrative account', async () => {
        const f = triggerFlow({ state: 'Off' });
        const audit = audited([f]);
        const { gateway } = fake(audit);
        const plan = createPlan(audit, planFlowStates(audit, [f], 'On'));
        await preflight(plan, audit, gateway, live());
        expect(outcome(plan.items[0], 'Trigger owner after this change')).toBe('Passed');
        gateway.currentUser.mockResolvedValue({ ...USER, ownerIsLicensed: false, ownerAccessMode: 1 });
        await preflight(plan, audit, gateway, live());
        expect(outcome(plan.items[0], 'Trigger owner after this change')).toBe('Warning');
        expect(plan.items[0].status).toBe('Ready');
    });
    it('warns about child flows that stay off and callers that stay on', async () => {
        const child = flow({ state: 'Off' });
        const parent = flow({ state: 'Off', childFlowIds: [child.workflowId] });
        expect(outcome((await ready([parent, child], 'On')).plan.items[1], 'Child flows are on')).toBeUndefined();
        const audit = audited([parent, child]);
        const plan = createPlan(audit, planFlowStates(audit, [parent], 'On'));
        await preflight(plan, audit, fake(audit).gateway, live());
        expect(outcome(plan.items[0], 'Child flows are on')).toBe('Warning');

        const called = flow();
        const caller = flow({ childFlowIds: [called.workflowId] });
        const second = audited([called, caller]);
        const off = createPlan(second, planFlowStates(second, [called], 'Off'));
        await preflight(off, second, fake(second).gateway, live());
        expect(outcome(off.items[0], 'Called by other flows')).toBe('Warning');
    });
    it('needs an explicit choice to use a connection that was not checked', async () => {
        const target = reference('target', { connectionId: null });
        const audit = audited([flow({ references: [uses('target')] }), flow({ references: [uses('target')] })], [target, reference('other', { connectionId: 'good' })]);
        const plan = createPlan(audit, [planRebind(audit, target, rebindCandidates(audit, target)[0])]);
        await preflight(plan, audit, fake(audit).gateway, live());
        expect(plan.items[0].status).toBe('NeedsReview');
        expect(decide(plan.items[0], true)).toBe('Ready');
        expect(outcome(plan.items[0], 'Affected flows')).toBe('Warning');
        plan.items[0].connector = 'shared_sql';
        await preflight(plan, audit, fake(audit).gateway, live());
        expect(decide(plan.items[0], true)).toBe('Blocked');
    });
});

describe('execution', () => {
    it('changes only approved, ready items, once, and verifies', async () => {
        const { plan, gateway, writes, states } = await ready([flow({ name: 'A' }), flow({ name: 'B' })]);
        const [first, second] = plan.items;
        const result = await execute(plan, new Set([first.id]), gateway, options());
        expect(result.items.map((i) => i.status)).toEqual(['Succeeded', 'Skipped']);
        expect(writes).toEqual([first.targetId]);
        expect(states.get(second.targetId)).toBe('On');
        expect(result).toMatchObject({ executedBy: 'Me', organizationId: 'org-1' });
    });
    it('does nothing without approval or when an item is not ready', async () => {
        const { plan, gateway, writes } = await ready([flow()]);
        await execute(plan, new Set(), gateway, options());
        plan.items[0].status = 'Blocked';
        await execute(plan, all(plan), gateway, options());
        expect(writes).toEqual([]);
    });
    it('skips an item that changed after approval', async () => {
        const { plan, gateway, writes, states } = await ready([flow()]);
        states.set(plan.items[0].targetId, 'Suspended');
        expect((await execute(plan, all(plan), gateway, options())).items[0].status).toBe('Skipped');
        expect(writes).toEqual([]);
    });
    it('stops writing when the connection is switched halfway', async () => {
        const { plan, gateway, writes } = await ready([flow(), flow()]);
        gateway.organizationId.mockResolvedValueOnce('org-1').mockResolvedValueOnce('org-1').mockResolvedValue('org-2');
        const result = await execute(plan, all(plan), gateway, options());
        expect(result.items.map((i) => i.status)).toEqual(['Succeeded', 'Skipped']);
        expect(writes).toHaveLength(1);
    });
    it('reports a refused write as failed, without retrying', async () => {
        const { plan, gateway } = await ready([flow()]);
        gateway.setFlowState.mockRejectedValue(new Error('0x80060467: Flow client error'));
        expect((await execute(plan, all(plan), gateway, options())).items[0]).toMatchObject({ status: 'Failed', observed: 'On' });
        expect(gateway.setFlowState).toHaveBeenCalledTimes(1);
    });
    it('reports a lost response as uncertain, or as succeeded when the change is there', async () => {
        const lost = await ready([flow()]);
        lost.gateway.setFlowState.mockRejectedValue(new Error('Request failed: socket hang up'));
        expect((await execute(lost.plan, all(lost.plan), lost.gateway, options())).items[0].status).toBe('Uncertain');
        expect(lost.gateway.setFlowState).toHaveBeenCalledTimes(1);

        const applied = await ready([flow()]);
        applied.gateway.setFlowState.mockImplementation(async (id) => {
            applied.states.set(id, 'Off');
            throw new Error('Request failed: socket hang up');
        });
        expect((await execute(applied.plan, all(applied.plan), applied.gateway, options())).items[0].status).toBe('Succeeded');
    });
    it('is uncertain when verification fails', async () => {
        const { plan, gateway } = await ready([flow()]);
        gateway.flow.mockResolvedValueOnce({ state: 'On' }).mockRejectedValue(new Error('offline'));
        expect((await execute(plan, all(plan), gateway, options())).items[0].status).toBe('Uncertain');
    });
    it('finishes the current item when cancelled and skips the rest', async () => {
        const { plan, gateway, writes } = await ready([flow(), flow()]);
        const controller = new AbortController();
        const run = execute(plan, all(plan), gateway, { ...options(controller.signal), onProgress: () => controller.abort() });
        expect((await run).items.map((i) => i.status)).toEqual(['Succeeded', 'Skipped']);
        expect(writes).toHaveLength(1);
    });
    it('rolls back what succeeded, through the same checks', async () => {
        const { audit, plan, gateway, states } = await ready([flow()]);
        const result = await execute(plan, all(plan), gateway, options());
        const back = planRollback(result);
        expect(back.items[0]).toMatchObject({ action: 'TurnOn', before: 'Off', after: 'On', status: 'Planned' });
        await preflight(back, audit, gateway, live());
        await execute(back, all(back), gateway, options());
        expect(states.get(back.items[0].targetId)).toBe('On');
        expect(executionCsv(result)).toContain('Succeeded,TurnOff');
    });
});

describe('Dataverse gateway', () => {
    const id = guid();
    const host = () => ({
        fetchXmlQuery: vi.fn(async () => ({ value: [{ statecode: 1, connectionid: ' c1 ', connectorid: 'x' }] })),
        queryData: vi.fn(async (q: string) => (q === 'WhoAmI()' ? { OrganizationId: id, UserId: id } : { AccessRights: 'ReadAccess, WriteAccess' }) as never),
        getEntityMetadata: vi.fn(),
        update: vi.fn(async () => undefined),
    });
    it('writes only the state of a flow or the connection of a reference', async () => {
        const h = host();
        const gateway = dataverseGateway(h);
        await gateway.setFlowState(id, 'On');
        await gateway.setFlowState(id, 'Off');
        await gateway.bindReference(id, ' c2 ');
        expect(h.update.mock.calls).toEqual([
            ['workflow', id, { statecode: 1, statuscode: 2 }],
            ['workflow', id, { statecode: 0, statuscode: 1 }],
            ['connectionreference', id, { connectionid: 'c2' }],
        ]);
        await expect(gateway.bindReference(id, ' ')).rejects.toThrow();
        expect(() => gateway.setFlowState('not-an-id', 'On')).toThrow();
    });
    it('reads live state and access rights', async () => {
        const gateway = dataverseGateway(host());
        expect(await gateway.flow(id)).toEqual({ state: 'On' });
        expect((await gateway.reference(id))?.connectionId).toBe('c1');
        expect(await gateway.canWrite('workflow', id)).toBe(true);
    });
});
