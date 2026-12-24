import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NOT_CHECKED } from '../src/core/health';
import { CancelledError, fetchAll, readCookie, type ReadOnlyHost, type Row } from '../src/dataverse/client';
import { rowCounter } from '../src/dataverse/queries';
import { audit, loadDashboard } from '../src/dataverse/services';

const signal = (): AbortSignal => new AbortController().signal;
const FLOW = '11111111-2222-3333-4444-555555555555';
const SECRET = 'https://example.invalid/callback?sig=secret-value';

function fakeHost(tables: Record<string, Row[] | Error>): ReadOnlyHost & { queries: string[] } {
    const queries: string[] = [];
    return {
        queries,
        fetchXmlQuery: async (xml) => {
            queries.push(xml);
            const rows = tables[/<entity name='(\w+)'/.exec(xml)![1]] ?? [];
            if (rows instanceof Error) throw rows;
            return { value: rows };
        },
        queryData: async (query) => (query === 'WhoAmI()' ? ({ OrganizationId: FLOW, UserId: FLOW } as never) : { value: [{ flowruntimetoliveinseconds: 0 }] }),
        getEntityMetadata: async (name) => ({ MetadataId: '', LogicalName: name, EntitySetName: 'annotations', PrimaryIdAttribute: 'annotationid' }),
    };
}
const workflow: Row = {
    workflowid: FLOW,
    name: 'Handle new notes',
    statecode: 1,
    statuscode: 2,
    modifiedon: '2020-01-01T00:00:00Z',
    clientdata: JSON.stringify({ properties: { connectionReferences: { shared_x: { connection: { connectionReferenceLogicalName: 'gone' } } }, definition: { url: SECRET } } }),
};
const request = { environmentName: 'DEV', environmentUrl: 'https://dev.example', toolVersion: '0', solution: null, readHealth: async () => NOT_CHECKED };

describe('paging', () => {
    it('decodes the cookie and follows pages until there are no more', async () => {
        const inner = '<cookie page="1"><id last="{A&B}" /></cookie>';
        const annotation = `<cookie pagenumber="2" pagingcookie="${encodeURIComponent(encodeURIComponent(inner))}" istracking="False" />`;
        expect(readCookie(annotation)).toBe(inner);
        const fetchXmlQuery = vi
            .fn()
            .mockResolvedValueOnce({ value: [{ a: 1 }], '@Microsoft.Dynamics.CRM.morerecords': true, '@Microsoft.Dynamics.CRM.fetchxmlpagingcookie': annotation })
            .mockResolvedValueOnce({ value: [{ a: 2 }], '@Microsoft.Dynamics.CRM.morerecords': false });
        const result = await fetchAll({ fetchXmlQuery } as unknown as ReadOnlyHost, "<entity name='x' />", { signal: signal() });
        expect(result.rows).toEqual([{ a: 1 }, { a: 2 }]);
        expect(fetchXmlQuery.mock.calls[1][0]).toContain("page='2' paging-cookie='&lt;cookie page=&quot;1&quot;");
    });
    it('stops at the row limit and says so', async () => {
        const host = { fetchXmlQuery: async () => ({ value: [{}, {}, {}], '@Microsoft.Dynamics.CRM.morerecords': true }) } as unknown as ReadOnlyHost;
        const result = await fetchAll(host, '', { signal: signal(), maxRows: 4 });
        expect([result.rows.length, result.truncated]).toEqual([4, true]);
    });
    it('stops when cancelled', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(fetchAll(fakeHost({}), '', { signal: controller.signal })).rejects.toBeInstanceOf(CancelledError);
    });
});

describe('audit', () => {
    it('finds problems and never keeps definitions', async () => {
        const result = await audit(fakeHost({ workflow: [workflow] }), request, signal(), () => undefined);
        expect(result.findings.map((f) => f.ruleId)).toEqual(['FHRC001']);
        expect(result.triggersChecked).toBe(true);
        expect(JSON.stringify(result)).not.toContain('secret-value');
    });
    it('still completes when trigger registrations are not readable', async () => {
        const result = await audit(fakeHost({ workflow: [workflow], callbackregistration: new Error('no privilege') }), request, signal(), () => undefined);
        expect(result.triggersChecked).toBe(false);
        expect(result.triggersNote).toContain('Not checked');
    });
    it('never asks for the callback URL', async () => {
        const host = fakeHost({ workflow: [workflow] });
        await audit(host, request, signal(), () => undefined);
        expect(host.queries.join()).not.toMatch(/attribute name='url'/i);
    });
});

describe('dashboard', () => {
    const load = (tables: Record<string, Row[] | Error>) => loadDashboard(fakeHost(tables), { solutionId: null, periodDays: 7, auditedFlows: null }, signal(), () => undefined);

    it('reads runs from the FlowRun table', async () => {
        const data = await load({ workflow: [workflow], flowrun: [{ _workflow_value: FLOW.toUpperCase(), status: 'Failed', starttime: new Date(Date.now() - 1000).toISOString() }] });
        expect(data.runs).toMatchObject({ total: 1, failed: 1 });
    });
    it('says run history is missing instead of showing zero failures', async () => {
        expect(await load({ workflow: [workflow] })).toMatchObject({ runs: null, runNote: expect.stringContaining('turned off') });
        expect(await load({ workflow: [workflow], flowrun: new Error('denied') })).toMatchObject({ runs: null, runNote: expect.stringContaining('denied') });
    });
});

describe('row counts', () => {
    it('treats the aggregate limit as a busy table and other errors as unknown', async () => {
        const failing = (message: string): ReadOnlyHost => ({ ...fakeHost({}), queryData: async () => { throw new Error(message); } });
        expect(await rowCounter(failing('AggregateQueryRecordLimit exceeded'), signal())('annotation', false, new Date())).toEqual({ rows: 50_000, atLeast: true });
        expect(await rowCounter(failing('denied'), signal())('annotation', false, new Date())).toBeNull();
        expect(await rowCounter(fakeHost({}), signal())("x' bad", false, new Date())).toBeNull();
    });
});

it('only the gateway can write to Dataverse', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const sources = files('src').filter((f) => f.endsWith('.ts')).map((f) => ({ name: f, text: readFileSync(f, 'utf8') }));
    const writers = sources.filter((f) => /(?:host|dataverse\(\)|dataverseAPI)\.(create|update|delete|execute|executeBatch|executeTransaction|createMultiple|updateMultiple|associate|disassociate)\(/.test(f.text.replaceAll(/dataverse\(\)\.(update|delete)\(\.\.\.args\)/g, '')));
    expect(writers.map((f) => f.name)).toEqual([join('src', 'dataverse', 'gateway.ts')]);
    expect(writers[0].text.match(/host\.update\(/g)).toHaveLength(2);
    expect(writers[0].text.match(/host\.delete\(.*/g)).toEqual(["host.delete('callbackregistration', guid(id)),"]);
    expect(sources.flatMap((f) => f.text.match(/(?<!typeof )window\.dataverseAPI/g) ?? [])).toHaveLength(1);
});
