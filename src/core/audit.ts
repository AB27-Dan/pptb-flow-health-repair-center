import { SEVERITY_RANK, type Finding } from './models';
import { RULES, type AuditContext, type AuditRule } from './rules';

/** Runs every rule. A broken rule is reported as a finding and never hides the others. */
export function runAudit(context: AuditContext, rules: AuditRule[] = RULES): Finding[] {
    const byId = new Map<string, Finding>();
    for (const rule of rules) {
        let findings: Finding[];
        try {
            findings = rule.evaluate(context);
        } catch (e) {
            findings = [
                {
                    id: `${rule.id}|-|error`,
                    ruleId: rule.id,
                    severity: 'Unknown',
                    status: 'NotChecked',
                    workflowId: null,
                    flowName: null,
                    referenceName: null,
                    title: 'Rule could not be evaluated',
                    description: `Rule ${rule.id} (${rule.title}) failed: ${(e as Error).message}`,
                    recommendedAction: 'Please report this as a bug.',
                    evidence: {},
                },
            ];
        }
        for (const f of findings) if (!byId.has(f.id)) byId.set(f.id, f);
    }
    return [...byId.values()].sort(
        (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.flowName ?? '').localeCompare(b.flowName ?? '') || a.ruleId.localeCompare(b.ruleId),
    );
}
