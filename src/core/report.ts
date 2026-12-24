import { SEVERITY_RANK, type AuditSnapshot, type Severity } from './models';
import { compareWarnings, type Baseline, type Difference } from './compare';
import type { Execution } from './repair';

/** RFC 4180 quoting, plus protection against spreadsheet formulas: flow names are user-controlled. */
export function csvCell(value: string | null | undefined): string {
    if (!value) return '';
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// The byte order mark lets Excel read non-ASCII names correctly.
const toCsv = (rows: (string | null)[][]): string => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function csv(snapshot: AuditSnapshot, header: string[], rows: (string | null)[][], extra: string[][] = []): string {
    const context = [
        ['# Flow Health & Repair Center', `v${snapshot.toolVersion}`],
        ['# Environment', snapshot.environmentName, snapshot.environmentUrl],
        ['# Scope', snapshot.scopeDescription],
        ['# Captured (UTC)', snapshot.capturedOnUtc, `Snapshot ${snapshot.snapshotId}`],
    ];
    return toCsv([...context, ...extra, header, ...rows]);
}

export function findingsCsv(s: AuditSnapshot): string {
    return csv(
        s,
        ['Severity', 'Status', 'RuleId', 'Title', 'Flow', 'WorkflowId', 'ConnectionReference', 'Description', 'RecommendedAction', 'Evidence', 'FindingId'],
        s.findings.map((f) => [
            f.severity,
            f.status,
            f.ruleId,
            f.title,
            f.flowName,
            f.workflowId,
            f.referenceName,
            f.description,
            f.recommendedAction,
            Object.entries(f.evidence).map(([k, v]) => `${k}=${v}`).join('; '),
            f.id,
        ]),
    );
}

export function differencesCsv(baseline: Baseline, s: AuditSnapshot, differences: Difference[]): string {
    return csv(
        s,
        ['Severity', 'Category', 'Name', 'Difference', 'Property', 'Baseline', 'Here', 'Note'],
        differences.map((d) => [d.severity, d.category, d.name, d.kind, d.property, d.baseline, d.current, d.note]),
        [['# Baseline', baseline.environmentName, baseline.environmentUrl, baseline.capturedOnUtc, `Snapshot ${baseline.snapshotId}`], ...compareWarnings(baseline, s).map((w) => ['# Note', w])],
    );
}

/** Most serious finding per flow. */
export function worstByFlow(s: AuditSnapshot): Map<string, Severity> {
    const worst = new Map<string, Severity>();
    for (const f of s.findings) {
        if (!f.workflowId) continue;
        const current = worst.get(f.workflowId);
        if (!current || SEVERITY_RANK[f.severity] > SEVERITY_RANK[current]) worst.set(f.workflowId, f.severity);
    }
    return worst;
}

export function inventoryCsv(s: AuditSnapshot): string {
    const worst = worstByFlow(s);
    const unique = (values: (string | null)[]): string => [...new Set(values.filter(Boolean))].join(' | ');
    return csv(
        s,
        ['Flow', 'WorkflowId', 'State', 'Owner', 'OwnerType', 'OwnerDisabled', 'Managed', 'Solutions', 'Connectors', 'ConnectionReferences', 'WorstSeverity', 'ModifiedOnUtc'],
        s.flows.map((f) => [
            f.name,
            f.workflowId,
            f.state,
            f.ownerName,
            f.ownerType,
            f.ownerIsDisabled === null ? '' : f.ownerIsDisabled ? 'Yes' : 'No',
            f.isManaged ? 'Yes' : 'No',
            f.solutions.join(' | '),
            unique(f.references.map((r) => r.apiName)),
            unique(f.references.map((r) => r.connectionReferenceLogicalName)),
            worst.get(f.workflowId) ?? 'None',
            f.modifiedOn?.toISOString() ?? '',
        ]),
    );
}

/** The model holds no definitions or callback URLs, so the snapshot can't contain them either. */
export const snapshotJson = (s: AuditSnapshot): string => JSON.stringify(s, null, 2);

export function executionCsv(e: Execution): string {
    return toCsv([
        ['# Flow Health & Repair Center execution report', `v${e.toolVersion}`],
        ['# Environment', e.environmentName, e.environmentUrl, e.organizationId],
        ['# Execution', e.id, `Plan ${e.planId}`, `Snapshot ${e.snapshotId}`],
        ['# Made by', e.executedBy],
        ['# Started and completed (UTC)', e.startedUtc, e.completedUtc],
        ['# Unchecked connections allowed', e.allowUnverified ? 'Yes' : 'No'],
        ['Status', 'Action', 'Target', 'TargetId', 'Before', 'Requested', 'Observed', 'Message', 'CompletedUtc'],
        ...e.items.map((i) => [i.status, i.action, i.targetName, i.targetId, i.before, i.requested, i.observed, i.message, i.completedUtc]),
    ]);
}
