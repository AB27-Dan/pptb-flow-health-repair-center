import { connectorName, SEVERITY_RANK, type AuditSnapshot, type ConnectionReference, type Flow, type Severity } from './models';

/** Rule FHRC007: differences between a baseline audit (for example UAT) and the current one. */
export interface Difference {
    category: 'Flow' | 'Connection reference';
    name: string;
    kind: 'Only in baseline' | 'Only here' | 'Changed' | 'Not compared';
    property: string;
    baseline: string;
    current: string;
    severity: Severity;
    note: string;
}

export type Baseline = Pick<AuditSnapshot, 'snapshotId' | 'capturedOnUtc' | 'environmentName' | 'environmentUrl' | 'organizationId' | 'scopeDescription' | 'solutionId' | 'flows' | 'connectionReferences'>;

const key = (name: string): string => name.trim().toLowerCase();
const yesNo = (v: boolean): string => (v ? 'Yes' : 'No');
const isBound = (r: ConnectionReference): boolean => !!r.connectionId?.trim();
const referencesOf = (f: Flow): string[] => [...new Set(f.references.flatMap((r) => (r.kind === 'ConnectionReference' && r.connectionReferenceLogicalName ? [key(r.connectionReferenceLogicalName)] : [])))].sort();
const embeddedIn = (f: Flow): number => f.references.filter((r) => r.kind === 'EmbeddedConnection').length;
const readable = (f: Flow): boolean => f.definitionLoaded && !f.definitionError;

/** Connection ids are never compared: they are always different between environments. */
export function compareSnapshots(baseline: Baseline, current: Baseline): Difference[] {
    const found = [...compareFlows(baseline.flows, current.flows), ...compareReferences(baseline, current)];
    return found.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.category.localeCompare(a.category) || a.name.localeCompare(b.name));
}

function compareFlows(baseline: Flow[], current: Flow[]): Difference[] {
    const found: Difference[] = [];
    const matches = new Map<Flow, Flow>();
    const left = new Set(current);
    const take = (expected: Flow, actual: Flow | undefined): void => {
        if (!actual) return;
        matches.set(expected, actual);
        left.delete(actual);
    };
    // All ids first, so a flow matched by name can't take the partner of a later one.
    const byId = new Map(current.map((f) => [f.workflowId, f]));
    for (const f of baseline) take(f, byId.get(f.workflowId));
    for (const f of baseline) if (!matches.has(f)) take(f, [...left].find((x) => key(x.name) === key(f.name)));

    for (const expected of baseline) {
        const actual = matches.get(expected);
        const add = (d: Partial<Difference> & Pick<Difference, 'severity'>): void => void found.push({ category: 'Flow', name: expected.name, kind: 'Changed', property: '', baseline: '', current: '', note: '', ...d });
        if (!actual) {
            add({ kind: 'Only in baseline', baseline: expected.state, severity: 'Warning', note: 'The flow is missing here.' });
            continue;
        }
        if (key(expected.name) !== key(actual.name)) add({ property: 'Name', baseline: expected.name, current: actual.name, severity: 'Info' });
        if (expected.state !== actual.state)
            add({ property: 'State', baseline: expected.state, current: actual.state, severity: actual.state === 'On' ? 'Info' : 'Warning', note: expected.state === 'On' ? 'The flow is on in the baseline but not here.' : '' });
        if (!readable(expected) || !readable(actual)) {
            add({ kind: 'Not compared', property: 'Definition', baseline: readable(expected) ? 'Read' : 'Not readable', current: readable(actual) ? 'Read' : 'Not readable', severity: 'Unknown', note: 'Connectors could not be compared.' });
        } else {
            const [a, b] = [referencesOf(expected).join(', '), referencesOf(actual).join(', ')];
            if (a !== b) add({ property: 'Connection references', baseline: a, current: b, severity: 'High', note: 'The flow uses other connection references than in the baseline.' });
            if (embeddedIn(expected) !== embeddedIn(actual)) add({ property: 'Embedded connections', baseline: String(embeddedIn(expected)), current: String(embeddedIn(actual)), severity: 'Warning' });
        }
        if (expected.isManaged !== actual.isManaged) add({ property: 'Managed', baseline: yesNo(expected.isManaged), current: yesNo(actual.isManaged), severity: 'Info' });
    }
    for (const f of left) found.push({ category: 'Flow', name: f.name, kind: 'Only here', property: '', baseline: '', current: f.state, severity: 'Info', note: 'The flow is not in the baseline.' });
    return found;
}

function compareReferences(baseline: Baseline, current: Baseline): Difference[] {
    const found: Difference[] = [];
    const left = new Map(current.connectionReferences.filter((r) => r.logicalName).map((r) => [key(r.logicalName), r]));
    const used = new Set(current.flows.flatMap(referencesOf));
    for (const expected of baseline.connectionReferences.filter((r) => r.logicalName)) {
        const name = key(expected.logicalName);
        const actual = left.get(name);
        left.delete(name);
        const add = (d: Partial<Difference> & Pick<Difference, 'severity'>): void =>
            void found.push({ category: 'Connection reference', name: expected.logicalName, kind: 'Changed', property: '', baseline: '', current: '', note: '', ...d });
        const connector = connectorName(expected.connectorId) ?? '';
        if (!actual) {
            add({ kind: 'Only in baseline', baseline: connector, severity: used.has(name) ? 'Critical' : 'Warning', note: used.has(name) ? 'Missing here, but flows here use it.' : 'Missing here.' });
            continue;
        }
        const here = connectorName(actual.connectorId) ?? '';
        if (key(connector) !== key(here)) add({ property: 'Connector', baseline: connector, current: here, severity: 'High' });
        if (isBound(expected) !== isBound(actual))
            add({ property: 'Has a connection', baseline: yesNo(isBound(expected)), current: yesNo(isBound(actual)), severity: isBound(actual) ? 'Info' : used.has(name) ? 'High' : 'Warning', note: isBound(actual) ? '' : 'It has a connection in the baseline but not here.' });
        if (expected.isActive !== actual.isActive) add({ property: 'Active', baseline: yesNo(expected.isActive), current: yesNo(actual.isActive), severity: actual.isActive ? 'Info' : 'High' });
    }
    for (const r of left.values()) found.push({ category: 'Connection reference', name: r.logicalName, kind: 'Only here', property: '', baseline: '', current: connectorName(r.connectorId) ?? '', severity: 'Info', note: 'Not in the baseline.' });
    return found;
}

/** Reasons why the comparison may mislead. */
export function compareWarnings(baseline: Baseline, current: Baseline): string[] {
    const warnings: string[] = [];
    if (baseline.organizationId && baseline.organizationId === current.organizationId) warnings.push('The baseline is from this same environment, so this shows what changed over time.');
    if (key(baseline.scopeDescription) !== key(current.scopeDescription)) warnings.push(`The scopes differ (baseline: ${baseline.scopeDescription}; here: ${current.scopeDescription}), so flows can look missing when they are only outside the scope.`);
    return warnings;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';

/** Reads a snapshot exported by this tool. Every field the comparison uses is checked, because the file may be edited. */
export function readSnapshot(content: string): Baseline {
    const wrong = new Error("This is not an audit snapshot from this tool. Use Export > Audit snapshot (JSON) in the other environment. Snapshots from the XrmToolBox edition can't be read.");
    let s: unknown;
    try {
        s = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
        throw wrong;
    }
    const usage = (u: unknown): boolean => isObject(u) && isText(u.kind) && (u.connectionReferenceLogicalName === null || isText(u.connectionReferenceLogicalName));
    const flow = (f: unknown): boolean => isObject(f) && isText(f.workflowId) && isText(f.name) && isText(f.state) && typeof f.isManaged === 'boolean' && Array.isArray(f.references) && f.references.every(usage);
    const reference = (r: unknown): boolean =>
        isObject(r) && isText(r.logicalName) && typeof r.isActive === 'boolean' && [r.connectorId, r.connectionId].every((v) => v === null || isText(v));
    const valid =
        isObject(s) &&
        [s.snapshotId, s.capturedOnUtc, s.environmentName, s.environmentUrl, s.scopeDescription].every(isText) &&
        !Number.isNaN(Date.parse(s.capturedOnUtc as string)) &&
        Array.isArray(s.flows) &&
        s.flows.every(flow) &&
        Array.isArray(s.connectionReferences) &&
        s.connectionReferences.every(reference);
    if (!valid) throw wrong;
    const { snapshotId, capturedOnUtc, environmentName, environmentUrl, organizationId = null, scopeDescription, solutionId = null, flows, connectionReferences } = s as unknown as Baseline;
    return { snapshotId, capturedOnUtc, environmentName, environmentUrl, organizationId, scopeDescription, solutionId, flows, connectionReferences };
}
