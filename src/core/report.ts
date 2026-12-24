import { SEVERITY_RANK, type AuditSnapshot, type Severity } from './models';

/** RFC 4180 quoting, plus protection against spreadsheet formulas: flow names are user-controlled. */
export function csvCell(value: string | null | undefined): string {
    if (!value) return '';
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csv(snapshot: AuditSnapshot, header: string[], rows: (string | null)[][]): string {
    const context = [
        ['# Flow Health & Repair Center', `v${snapshot.toolVersion}`],
        ['# Environment', snapshot.environmentName, snapshot.environmentUrl],
        ['# Scope', snapshot.scopeDescription],
        ['# Captured (UTC)', snapshot.capturedOnUtc, `Snapshot ${snapshot.snapshotId}`],
    ];
    // The byte order mark lets Excel read non-ASCII flow names correctly.
    return '\uFEFF' + [...context, header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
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
