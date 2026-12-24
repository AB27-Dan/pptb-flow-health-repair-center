import type { AttentionItem } from '../core/attention';
import { explainError } from '../core/errors';
import { findConnection, healthOf, type HealthState } from '../core/health';
import { SEVERITY_RANK, connectorName, messageName, ownerState, scopeName, isUnlicensedOrAdministrative, type AuditSnapshot, type ConnectionReference, type Dashboard, type Finding, type Flow, type RunFailure, type Severity, type TriggerRegistration } from '../core/models';
import { flowsUsing, flowsWithTriggerProblem } from '../core/repair';
import { worstByFlow } from '../core/report';
import { successRate } from '../core/stats';
import { failingFlows, runsChart } from './charts';
import { badge, facts, formatDate, formatNumber, h, type Child } from './dom';
import { masterDetail } from './table';

export interface Actions {
    openFlow: (workflowId: string) => void;
    showFlow: (workflowId: string) => void;
    copy: (text: string) => void;
    runAudit: () => void;
    repairMode: boolean;
    busy: boolean;
    enableRepair: () => void;
    /** Ticked flows, kept while you switch tabs. */
    ticked: Set<string>;
    planFlows: (flows: Flow[], desired: 'On' | 'Off') => void;
    planRebind: (reference: ConnectionReference) => void;
    planTriggers: (flows: Flow[]) => void;
}

export const section = (title: string, ...children: Child[]): HTMLElement => h('section', { class: 'card' }, h('h2', {}, title), ...children);
export const block = (title: string, text: string): HTMLElement | null => (text ? h('div', { class: 'block' }, h('h4', {}, title), h('p', {}, text)) : null);
export const button = (label: string, onClick: () => void): HTMLElement => h('button', { type: 'button', onClick }, label);

export function needsAudit(actions: Actions, what: string): HTMLElement {
    return h('div', { class: 'placeholder' }, h('p', {}, `Run an audit to see ${what}. It only reads data.`), h('button', { type: 'button', class: 'primary', onClick: actions.runAudit }, 'Run audit'));
}

// ---- Dashboard

const urgentCount = (items: AttentionItem[]): number => items.filter((i) => i.level !== 'Warning').length;

export function verdict(data: Dashboard, items: AttentionItem[]): { level: string; text: string } {
    const urgent = urgentCount(items);
    if (urgent > 0) return { level: 'Critical', text: `${urgent} flow${urgent === 1 ? ' needs' : 's need'} attention now` };
    if (items.length > 0) return { level: 'Warning', text: `Nothing urgent; ${items.length} flow${items.length === 1 ? '' : 's'} to review` };
    if (data.flows.length === 0) return { level: 'Unknown', text: 'No cloud flows found in this scope' };
    // Without run history or complete data, "healthy" would be a guess.
    if (!data.runs || data.truncated) return { level: 'Unknown', text: 'No problems found, but run history is missing or incomplete' };
    return { level: 'OK', text: 'No problems found in this period' };
}

export function dashboardView(data: Dashboard, items: AttentionItem[], audit: AuditSnapshot | null, actions: Actions): HTMLElement {
    const top = verdict(data, items);
    const urgent = urgentCount(items);
    const on = data.flows.filter((f) => f.state === 'On').length;
    const suspended = data.flows.filter((f) => f.state === 'Suspended').length;
    const rate = data.runs && successRate(data.runs);
    const plus = data.truncated ? '+' : '';
    const tile = (label: string, value: string, note: string): HTMLElement => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), h('div', { class: 'muted' }, note));

    return h(
        'div',
        { class: 'dashboard' },
        h(
            'div',
            { class: `verdict verdict-${top.level.toLowerCase()}` },
            badge(top.level, top.text),
            h('span', { class: 'muted' }, audit ? `Includes the audit from ${formatDate(new Date(audit.capturedOnUtc))}.` : 'Run an audit to add connection and trigger checks.'),
        ),
        h(
            'div',
            { class: 'tiles' },
            tile('Need attention now', formatNumber(urgent), `${items.length > urgent ? `plus ${formatNumber(items.length - urgent)} to review, ` : ''}of ${formatNumber(data.flows.length)} flows`),
            tile('Failed runs', data.runs ? formatNumber(data.runs.failed) + plus : 'Not available', data.runs ? `of ${formatNumber(data.runs.total)}${plus} runs` : 'No run history'),
            tile('Success rate', typeof rate === 'number' ? `${(Math.floor(rate * 1000) / 10).toLocaleString()}%` : 'Not available', 'Succeeded and failed runs only'),
            tile('Flows switched on', formatNumber(on), suspended > 0 ? `${suspended} suspended` : 'None suspended'),
        ),
        h('p', { class: 'muted note' }, `${data.runNote} ${data.silentNote}`),
        section(
            'Needs attention or review',
            masterDetail<AttentionItem>({
                label: 'flows that need attention',
                rows: items,
                key: (i) => i.workflowId,
                search: (i) => `${i.flowName} ${i.problem} ${i.explanation}`,
                empty: 'Nothing found in this scope and period.',
                selected: items[0]?.workflowId,
                columns: [
                    { title: 'Level', cell: (i) => badge(i.level), sort: (i) => -SEVERITY_RANK[i.level], width: '110px' },
                    { title: 'Flow', cell: (i) => i.flowName, sort: (i) => i.flowName },
                    { title: 'Problem', cell: (i) => i.problem, sort: (i) => i.problem },
                    { title: 'Failed', cell: (i) => (i.runs > 0 ? `${i.failedRuns}/${i.runs}` : ''), sort: (i) => i.failedRuns, width: '80px', numeric: true },
                ],
                detail: (i) =>
                    h(
                        'div',
                        {},
                        h('h3', {}, i.flowName),
                        h('p', {}, badge(i.level, i.problem)),
                        block('What is wrong', i.explanation),
                        block('What to do', i.whatToDo),
                        block('Evidence', i.evidence),
                        block('Also', i.otherProblems.join('; ')),
                        h('div', { class: 'actions' }, button('Open in Power Automate', () => actions.openFlow(i.workflowId)), audit && button('Show in Flows', () => actions.showFlow(i.workflowId))),
                    ),
            }),
        ),
        data.runs &&
            h(
                'div',
                { class: 'columns' },
                section(`Runs per ${data.runs.hourly ? 'hour' : 'day'}`, runsChart(data.runs)),
                section('Flows with most failures', failingFlows(data.runs.perFlow, actions.openFlow)),
            ),
        data.runs && data.runs.recentFailures.length > 0 && section('Recent failures', failuresTable(data.runs.recentFailures, actions)),
    );
}

function failuresTable(failures: RunFailure[], actions: Actions): HTMLElement {
    const rows = failures.map((f, index) => ({ ...f, index, error: explainError(f.errorCode, f.errorMessage) }));
    return masterDetail({
        label: 'recent failures',
        rows,
        key: (r) => String(r.index),
        search: (r) => `${r.flowName} ${r.error.title} ${r.error.detail}`,
        empty: 'No failures.',
        columns: [
            { title: 'Started', cell: (r) => formatDate(r.start), sort: (r) => r.start.getTime(), width: '200px' },
            { title: 'Flow', cell: (r) => r.flowName, sort: (r) => r.flowName },
            { title: 'Error', cell: (r) => r.error.title, sort: (r) => r.error.title },
        ],
        detail: (r) =>
            h(
                'div',
                {},
                h('h3', {}, r.error.title),
                h('p', { class: 'muted' }, `${r.flowName}, ${formatDate(r.start)}`),
                block('What it means', r.error.explanation),
                block('What to do', r.error.whatToDo),
                block('Message', r.error.detail),
                h('div', { class: 'actions' }, button('Open in Power Automate', () => actions.openFlow(r.workflowId))),
            ),
    });
}

// ---- Findings

const FLOW_FILTERS = { all: 'All flows and references', on: 'Flows that are On', unmanaged: 'Unmanaged flows', managed: 'Managed flows' } as const;
export type FlowFilter = keyof typeof FLOW_FILTERS;

/** Findings about a reference, not a flow, only show when all flows are shown. */
export function filterFindings(audit: AuditSnapshot, minimum: number, filter: FlowFilter): Finding[] {
    const flows = new Set(audit.flows.filter((f) => flowMatches(f, filter)).map((f) => f.workflowId));
    return audit.findings.filter((f) => SEVERITY_RANK[f.severity] >= minimum && (filter === 'all' || (f.workflowId !== null && flows.has(f.workflowId))));
}

export function findingsView(audit: AuditSnapshot, actions: Actions): HTMLElement {
    let minimum = 0;
    let flowFilter: FlowFilter = 'all';
    const flowSelect = h(
        'select',
        {
            'aria-label': 'Flows',
            onChange: (e: Event) => {
                flowFilter = (e.target as HTMLSelectElement).value as FlowFilter;
                draw();
            },
        },
        ...Object.entries(FLOW_FILTERS).map(([value, label]) => h('option', { value }, label)),
    );
    const holder = h('div', { class: 'fill' });
    const filter = h(
        'select',
        {
            'aria-label': 'Severity',
            onChange: (e: Event) => {
                minimum = Number((e.target as HTMLSelectElement).value);
                draw();
            },
        },
        h('option', { value: '0' }, 'All severities'),
        h('option', { value: String(SEVERITY_RANK.Warning) }, 'Warning or worse'),
        h('option', { value: String(SEVERITY_RANK.High) }, 'High or worse'),
    );
    const draw = (): void =>
        holder.replaceChildren(
            masterDetail<Finding>({
                label: 'findings',
                rows: filterFindings(audit, minimum, flowFilter),
                key: (f) => f.id,
                search: (f) => `${f.ruleId} ${f.title} ${f.flowName} ${f.referenceName} ${f.description}`,
                empty: 'No findings for this choice.',
                controls: [filter, flowSelect],
                columns: [
                    { title: 'Severity', cell: (f) => badge(f.severity), sort: (f) => -SEVERITY_RANK[f.severity], width: '110px' },
                    { title: 'Problem', cell: (f) => f.title, sort: (f) => f.title },
                    { title: 'Flow or reference', cell: (f) => f.flowName ?? f.referenceName ?? '', sort: (f) => f.flowName ?? f.referenceName ?? '' },
                    { title: 'Rule', cell: (f) => f.ruleId, sort: (f) => f.ruleId, width: '90px' },
                ],
                detail: (f) => findingDetail(f, actions, true),
            }),
        );
    draw();
    return h('div', { class: 'fill' }, h('p', { class: 'muted note' }, `Connection sign-in: ${audit.connectionHealth.note} Triggers: ${audit.triggersNote}`), holder);
}

const STATUS_TEXT = { Confirmed: 'Confirmed by data the tool read', Unverified: 'Likely, but not fully proven', NotChecked: 'Could not be checked' } as const;

function findingDetail(f: Finding, actions: Actions, withActions: boolean): HTMLElement {
    const id = f.workflowId;
    return h(
        'div',
        { class: 'finding' },
        h('h3', {}, f.title),
        h('p', {}, badge(f.severity), h('span', { class: 'muted' }, ` ${f.ruleId}. ${STATUS_TEXT[f.status]}.`)),
        withActions && f.flowName && h('p', {}, f.flowName),
        block('What is wrong', f.description),
        block('What to do', f.recommendedAction),
        Object.keys(f.evidence).length > 0 && h('div', { class: 'block' }, h('h4', {}, 'Evidence'), facts(Object.entries(f.evidence))),
        withActions && id && h('div', { class: 'actions' }, button('Show in Flows', () => actions.showFlow(id)), button('Open in Power Automate', () => actions.openFlow(id))),
    );
}

// ---- Flows

const flowMatches = (f: Flow, filter: FlowFilter): boolean => filter === 'all' || (filter === 'on' ? f.state === 'On' : f.isManaged === (filter === 'managed'));

export function flowsView(audit: AuditSnapshot, actions: Actions, selected: string | null): HTMLElement {
    let filter: FlowFilter = 'all';
    const table = h('div', { class: 'fill' });
    const select = h(
        'select',
        {
            'aria-label': 'Flows',
            onChange: (e: Event) => {
                filter = (e.target as HTMLSelectElement).value as FlowFilter;
                draw();
            },
        },
        ...Object.entries({ ...FLOW_FILTERS, all: 'All flows' }).map(([value, label]) => h('option', { value }, label)),
    );
    const ticked = (): Flow[] => audit.flows.filter((f) => actions.ticked.has(f.workflowId));
    const summary = h('span', { role: 'status' });
    const change = (desired: 'On' | 'Off'): HTMLButtonElement => h('button', { type: 'button', onClick: () => actions.planFlows(ticked(), desired) }, `Turn ${desired.toLowerCase()} ticked...`);
    const [on, off] = [change('On'), change('Off')];
    const update = (): void => {
        const flows = ticked();
        const count = (state: Flow['state']): number => flows.filter((f) => f.state === state).length;
        summary.textContent = flows.length === 0 ? 'Tick the flows you want to turn on or off.' : `${flows.length} ticked: ${count('On')} on, ${count('Off')} off, ${count('Suspended')} suspended.`;
        on.disabled = actions.busy || flows.length === count('On');
        off.disabled = actions.busy || flows.length === count('Off');
    };
    const draw = (): void => table.replaceChildren(flowTable(audit, actions, selected, audit.flows.filter((f) => flowMatches(f, filter)), select, update));
    draw();
    update();
    return h('div', { class: 'fill' }, actions.repairMode && h('div', { class: 'toolbar' }, on, off, summary), table);
}

function flowTable(audit: AuditSnapshot, actions: Actions, selected: string | null, rows: Flow[], select: HTMLElement, onTick: () => void): HTMLElement {
    const worst = worstByFlow(audit);
    const names = new Map(audit.flows.map((f) => [f.workflowId, f.name]));
    const rank = (f: Flow): number => (worst.has(f.workflowId) ? SEVERITY_RANK[worst.get(f.workflowId)!] : -1);
    return masterDetail<Flow>({
        label: 'flows',
        ticks: actions.repairMode ? { set: actions.ticked, onChange: onTick } : undefined,
        controls: [select],
        rows: [...rows].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name)),
        key: (f) => f.workflowId,
        selected,
        search: (f) => [f.name, f.ownerName, ...f.solutions, ...f.references.flatMap((r) => [r.apiName, r.connectionReferenceLogicalName])].join(' '),
        empty: 'No cloud flows in this scope.',
        columns: [
            // Neutral, not green: the audit doesn't look at run results, so a flow without findings can still be failing.
            { title: 'Audit result', cell: (f) => badge(worst.get(f.workflowId) ?? 'None', worst.get(f.workflowId) ?? 'No findings'), sort: (f) => -rank(f), width: '130px' },
            { title: 'Flow', cell: (f) => f.name, sort: (f) => f.name },
            { title: 'State', cell: (f) => f.state, sort: (f) => f.state, width: '95px' },
            { title: 'Owner', cell: (f) => f.ownerName ?? '', sort: (f) => f.ownerName ?? '' },
            { title: 'Connectors', cell: (f) => String(new Set(f.references.map((r) => r.apiName)).size), sort: (f) => f.references.length, width: '95px', numeric: true },
        ],
        detail: (f) => {
            const findings = audit.findings.filter((x) => x.workflowId === f.workflowId);
            return h(
                'div',
                {},
                h('h3', {}, f.name),
                h('div', { class: 'actions' }, button('Open in Power Automate', () => actions.openFlow(f.workflowId)), button('Copy flow ID', () => actions.copy(f.workflowId))),
                facts([
                    ['State', f.state],
                    ['Owner', f.ownerName],
                    ['Changed', formatDate(f.modifiedOn)],
                    ['Managed', f.isManaged ? 'Yes' : 'No'],
                    ['Solutions', f.solutions.join(', ')],
                    ['Trigger table', f.trigger && `${f.trigger.tableName} (${messageName(f.trigger.message) || 'unknown event'})`],
                    ['Trigger scope', scopeName(f.trigger?.scope ?? null)],
                    ['Row filter', f.trigger?.filterExpression],
                    ['Column filter', f.trigger?.filteringAttributes],
                    ['Trigger conditions', f.triggerConditions.join('; ')],
                    ['Child flows', f.childFlowIds.map((id) => names.get(id) ?? id).join(', ')],
                ]),
                f.references.length > 0 &&
                    h('div', { class: 'block' }, h('h4', {}, 'Connectors'), h('ul', {}, ...f.references.map((r) => h('li', {}, `${r.apiName ?? r.definitionKey}: ${r.connectionReferenceLogicalName ?? (r.kind === 'EmbeddedConnection' ? 'embedded connection' : 'not recognised')}`)))),
                h('h4', {}, findings.length > 0 ? `Findings (${findings.length})` : 'No audit findings. Run results are on the Dashboard.'),
                ...findings.map((x) => findingDetail(x, actions, false)),
            );
        },
    });
}

// ---- Connections

export function connectionsView(audit: AuditSnapshot, actions: Actions): HTMLElement {
    const rows = audit.connectionReferences.map((reference) => ({ reference, flows: flowsUsing(audit, reference.logicalName) }));
    type Row = (typeof rows)[number];
    const states: Record<HealthState, [string, string]> = { Connected: ['OK', 'Working'], Error: ['Critical', 'Not working'], NoStatus: ['Unknown', 'Status unknown'], NotVisible: ['Unknown', 'Not visible to you'], NotChecked: ['None', 'Has a connection'] };
    const status = (r: Row): [string, string] =>
        !r.reference.connectionId?.trim() ? [r.flows.length > 0 ? 'High' : 'Info', 'No connection'] : !r.reference.isActive ? ['High', 'Inactive'] : states[healthOf(audit.connectionHealth, r.reference.connectionId)];
    const rank = (r: Row): number => ['Critical', 'High', 'Unknown', 'Info', 'None', 'OK'].indexOf(status(r)[0]);
    rows.sort((a, b) => rank(a) - rank(b) || b.flows.length - a.flows.length || a.reference.logicalName.localeCompare(b.reference.logicalName));
    return h(
        'div',
        { class: 'fill' },
        h('p', { class: 'muted note' }, 'Every connection reference in the environment, with the audited flows that use it.', ` Connection sign-in: ${audit.connectionHealth.note}`),
        masterDetail<Row>({
            label: 'connection references',
            rows,
            key: (r) => r.reference.id,
            search: (r) => `${r.reference.logicalName} ${r.reference.displayName ?? ''} ${r.reference.connectorId ?? ''} ${r.flows.map((f) => f.name).join(' ')}`,
            empty: 'No connection references found.',
            columns: [
                { title: 'Status', cell: (r) => badge(...status(r)), sort: rank, width: '170px' },
                { title: 'Connection reference', cell: (r) => r.reference.displayName ?? r.reference.logicalName, sort: (r) => r.reference.displayName ?? r.reference.logicalName },
                { title: 'Connector', cell: (r) => connectorName(r.reference.connectorId) ?? '', sort: (r) => connectorName(r.reference.connectorId) ?? '' },
                { title: 'Flows', cell: (r) => String(r.flows.length), sort: (r) => r.flows.length, width: '70px', numeric: true },
            ],
            detail: (r) =>
                h(
                    'div',
                    {},
                    h('h3', {}, r.reference.displayName ?? r.reference.logicalName),
                    h('p', {}, badge(...status(r))),
                    facts([
                        ['Logical name', r.reference.logicalName],
                        ['Connector', connectorName(r.reference.connectorId)],
                        ['Connection', r.reference.connectionId],
                        ['Connection name', findConnection(audit.connectionHealth, r.reference.connectionId)?.displayName],
                        ['Error', findConnection(audit.connectionHealth, r.reference.connectionId)?.detail],
                        ['Managed', r.reference.isManaged ? 'Yes' : 'No'],
                        ['Changed', formatDate(r.reference.modifiedOn)],
                    ]),
                    h('div', { class: 'actions' }, actions.repairMode ? h('button', { type: 'button', disabled: actions.busy, onClick: () => actions.planRebind(r.reference) }, 'Change connection...') : button('Turn on repair mode to change it', actions.enableRepair)),
                    h('div', { class: 'block' }, h('h4', {}, `Used by ${r.flows.length} audited flow(s)`), h('ul', {}, ...r.flows.map((f) => h('li', {}, `${f.name} (${f.state})`)))),
                ),
        }),
    );
}

// ---- Triggers

type TriggerRow = { key: string; registration: TriggerRegistration | null; flow: Flow | null };

export function triggersView(audit: AuditSnapshot, actions: Actions): HTMLElement {
    if (!audit.triggersChecked) return h('div', { class: 'placeholder' }, h('p', {}, audit.triggersNote));
    const flows = new Map(audit.flows.map((f) => [f.workflowId, f]));
    const registered = new Set(audit.triggerRegistrations.map((r) => r.workflowId));
    const outside = audit.solutionId !== null;
    const rows: TriggerRow[] = [
        ...audit.flows.filter((f) => f.state === 'On' && f.trigger && !registered.has(f.workflowId)).map((flow) => ({ key: `flow-${flow.workflowId}`, registration: null, flow })),
        ...audit.triggerRegistrations.map((registration) => ({ key: registration.id, registration, flow: flows.get(registration.workflowId ?? '') ?? null })),
    ];
    const table = (r: TriggerRow): string => r.registration?.entityName ?? r.flow?.trigger?.tableName ?? '';
    const flowName = (r: TriggerRow): string => r.flow?.name ?? (r.registration?.workflowId ? (outside ? 'Flow outside this scope' : 'Flow not found') : 'Older name format, flow unknown');
    const level = (r: TriggerRow): Severity | 'OK' => {
        if (!r.registration) return audit.findings.find((f) => f.ruleId === 'FHRC016' && f.workflowId === r.flow?.workflowId)?.severity ?? 'Unknown';
        if (r.registration.ownerIsDisabled) return 'Critical';
        if (isUnlicensedOrAdministrative(r.registration)) return 'High';
        return ownerState(r.registration) === 'Unknown' ? 'Unknown' : 'OK';
    };
    const state = (r: TriggerRow): string => (r.registration ? ownerState(r.registration) : 'Not registered');
    const rank = (r: TriggerRow): number => {
        const l = level(r);
        return l === 'OK' ? -1 : SEVERITY_RANK[l];
    };
    rows.sort((a, b) => rank(b) - rank(a));
    const broken = flowsWithTriggerProblem(audit);
    const repairButton = (label: string, target: Flow[]): HTMLElement =>
        actions.repairMode ? h('button', { type: 'button', disabled: actions.busy, onClick: () => actions.planTriggers(target) }, label) : button('Turn on repair mode to repair it', actions.enableRepair);

    return h(
        'div',
        { class: 'fill' },
        broken.length > 0 &&
            h(
                'div',
                { class: 'toolbar' },
                actions.repairMode ? repairButton(`Repair ${broken.length} trigger${broken.length === 1 ? '' : 's'}...`, broken) : button('Turn on repair mode...', actions.enableRepair),
                h('span', {}, `${broken.length} flow${broken.length === 1 ? ' has' : 's have'} a trigger that can be repaired. You approve each one separately.`),
            ),
        h('p', { class: 'muted note' }, 'Each Dataverse trigger has a hidden registration owned by whoever turned the flow on. If that account is disabled or unlicensed, the flow can stay On and never run. Search by owner when someone leaves.'),
        masterDetail<TriggerRow>({
            label: 'triggers',
            rows,
            key: (r) => r.key,
            search: (r) => `${flowName(r)} ${table(r)} ${r.registration?.ownerName ?? ''} ${state(r)}`,
            empty: 'No Dataverse trigger registrations found.',
            columns: [
                { title: 'Owner state', cell: (r) => badge(level(r), state(r)), sort: (r) => -rank(r), width: '210px' },
                { title: 'Flow', cell: flowName, sort: flowName },
                { title: 'Table', cell: table, sort: table },
                { title: 'Registration owner', cell: (r) => r.registration?.ownerName ?? '', sort: (r) => r.registration?.ownerName ?? '' },
            ],
            detail: (r) => {
                const findings = audit.findings.filter((f) => f.workflowId === r.flow?.workflowId && f.ruleId >= 'FHRC016' && f.ruleId <= 'FHRC021');
                const id = r.registration?.id;
                return h(
                    'div',
                    {},
                    h('h3', {}, flowName(r)),
                    h('p', {}, badge(level(r), state(r))),
                    facts([
                        ['Table', table(r)],
                        ['Event', messageName(r.flow?.trigger?.message ?? null) || r.registration?.sdkMessageName],
                        ['Scope', scopeName(r.registration?.scope ?? r.flow?.trigger?.scope ?? null)],
                        ['Registration owner', r.registration?.ownerName],
                        ['Flow owner', r.flow?.ownerName],
                        ['Registered', formatDate(r.registration?.modifiedOn ?? null)],
                        ['Row filter', r.registration?.filterExpression ?? r.flow?.trigger?.filterExpression],
                        ['Column filter', r.registration?.filteringAttributes ?? r.flow?.trigger?.filteringAttributes],
                        ['Registration ID', id],
                    ]),
                    h('div', { class: 'actions' }, r.flow && broken.includes(r.flow) && repairButton('Repair trigger...', [r.flow]), r.flow && button('Open in Power Automate', () => actions.openFlow(r.flow!.workflowId)), id && button('Copy registration ID', () => actions.copy(id))),
                    ...findings.map((f) => findingDetail(f, actions, false)),
                );
            },
        }),
    );
}
