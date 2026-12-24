import { compareSnapshots, compareWarnings, type Baseline, type Difference } from '../core/compare';
import { SEVERITY_RANK, type AuditSnapshot } from '../core/models';
import { badge, facts, formatDate, h } from './dom';
import { masterDetail } from './table';
import { button, section } from './views';

export interface CompareActions {
    busy: boolean;
    useCurrent: () => void;
    chooseFile: () => void;
    clear: () => void;
    runAudit: () => void;
    save: (differences: Difference[]) => void;
}

export function compareView(baseline: Baseline | null, audit: AuditSnapshot | null, a: CompareActions): HTMLElement {
    const useCurrent = audit && h('button', { type: 'button', onClick: a.useCurrent }, `Use this audit of ${audit.environmentName} as the baseline`);
    if (!baseline) {
        return section(
            'Compare two environments',
            h('p', { class: 'note' }, 'Find flows and connection references that differ, for example between UAT and production.'),
            h('ol', { class: 'steps' }, h('li', {}, 'Run the audit in the first environment and use it as the baseline, or choose a snapshot you exported earlier.'), h('li', {}, 'Connect this tool to the second environment and run the audit there, with the same scope.'), h('li', {}, 'Come back to this tab.')),
            h('div', { class: 'actions spaced' }, useCurrent, button('Choose a snapshot file...', a.chooseFile)),
        );
    }
    const header = (...children: (HTMLElement | null)[]): HTMLElement =>
        section(
            `Baseline: ${baseline.environmentName}`,
            h('p', { class: 'muted' }, `${baseline.scopeDescription}, audited ${formatDate(new Date(baseline.capturedOnUtc))}. ${baseline.flows.length} flows and ${baseline.connectionReferences.length} connection references.`),
            ...children,
        );
    const change = h('div', { class: 'actions spaced' }, button('Remove baseline', a.clear), button('Choose another file...', a.chooseFile));
    if (!audit) return h('div', { class: 'fill' }, header(change), h('div', { class: 'placeholder' }, h('p', {}, 'Run the audit in the environment you want to compare with the baseline.'), h('button', { type: 'button', class: 'primary', disabled: a.busy, onClick: a.runAudit }, 'Run audit')));
    if (baseline.snapshotId === audit.snapshotId) return header(h('p', { class: 'spaced' }, 'This audit is now the baseline. Connect to the other environment and run the audit there. The baseline is kept until you close the tool.'), change);

    const differences = compareSnapshots(baseline, audit);
    if (differences.length > 0) change.append(button('Save differences (CSV)', () => a.save(differences)));
    const id = (d: Difference): string => `${d.category}|${d.name}|${d.kind}|${d.property}|${d.baseline}|${d.current}`;
    return h(
        'div',
        { class: 'fill' },
        header(...compareWarnings(baseline, audit).map((w) => h('p', { class: 'spaced' }, badge('Warning', w))), change),
        masterDetail<Difference>({
            label: 'differences',
            rows: differences,
            key: id,
            search: (d) => `${d.category} ${d.name} ${d.kind} ${d.property} ${d.baseline} ${d.current}`,
            empty: 'No differences found.',
            columns: [
                { title: 'Severity', cell: (d) => badge(d.severity), sort: (d) => -SEVERITY_RANK[d.severity], width: '110px' },
                { title: 'Name', cell: (d) => d.name, sort: (d) => d.name },
                { title: 'Difference', cell: (d) => (d.kind === 'Changed' ? `${d.property} differs` : d.kind), sort: (d) => `${d.kind} ${d.property}` },
                { title: 'Type', cell: (d) => d.category, sort: (d) => d.category, width: '180px' },
            ],
            detail: (d) =>
                h(
                    'div',
                    {},
                    h('h3', {}, d.name),
                    h('p', {}, badge(d.severity, d.kind === 'Changed' ? `${d.property} differs` : d.kind)),
                    facts([
                        ['Type', d.category],
                        [baseline.environmentName, d.baseline || (d.kind === 'Only here' ? 'Does not exist' : '(none)')],
                        [audit.environmentName === baseline.environmentName ? 'Now' : audit.environmentName, d.current || (d.kind === 'Only in baseline' ? 'Does not exist' : '(none)')],
                    ]),
                    d.note && h('p', {}, d.note),
                ),
        }),
    );
}
