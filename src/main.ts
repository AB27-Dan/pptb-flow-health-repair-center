import { buildAttention } from './core/attention';
import { readSnapshot, type Baseline } from './core/compare';
import type { HealthState } from './core/health';
import type { AuditSnapshot, ConnectionReference, Dashboard, Solution } from './core/models';
import { createPlan, decide, execute, planFlowStates, planRebind, planRollback, planTriggerRepairs, preflight, rebindCandidates, type Execution, type RepairPlan } from './core/repair';
import { differencesCsv, executionCsv, findingsCsv, inventoryCsv, snapshotJson } from './core/report';
import { CancelledError, throwIfCancelled, type ReadOnlyHost } from './dataverse/client';
import { readConnectionHealth } from './dataverse/connections';
import { dataverseGateway } from './dataverse/gateway';
import { getEnvironmentId, getSolutions } from './dataverse/queries';
import { audit as runAuditOn, loadDashboard, type Progress } from './dataverse/services';
import { compareView, type CompareActions } from './ui/compare-view';
import { ask } from './ui/dialog';
import { formatDate, h } from './ui/dom';
import { repairView, type RepairActions } from './ui/repair-view';
import { connectionsView, dashboardView, findingsView, flowsView, needsAudit, triggersView, type Actions } from './ui/views';

type Tab = 'dashboard' | 'findings' | 'flows' | 'connections' | 'triggers' | 'compare' | 'repair';
const TABS: [Tab, string][] = [
    ['dashboard', 'Dashboard'],
    ['findings', 'Findings'],
    ['flows', 'Flows'],
    ['connections', 'Connections'],
    ['triggers', 'Triggers'],
    ['compare', 'Compare'],
    ['repair', 'Repair'],
];

const state = {
    connection: null as ToolBoxAPI.Connection | null,
    environmentId: null as string | null,
    solutions: [] as Solution[],
    solution: null as Solution | null,
    periodDays: 7,
    dashboard: null as Dashboard | null,
    audit: null as AuditSnapshot | null,
    tab: 'dashboard' as Tab,
    selectedFlow: null as string | null,
    error: null as string | null,
    job: null as AbortController | null,
    /** Off until the user turns it on, and off again after every connection change. */
    repairMode: false,
    /** Kept when the connection changes: comparing environments is the point. */
    baseline: null as Baseline | null,
    plan: null as RepairPlan | null,
    approved: new Set<string>(),
    ticked: new Set<string>(),
    executions: [] as Execution[],
    /** Set while changes are being made. No other work may start until it settles. */
    executing: null as Promise<void> | null,
};

const root = document.getElementById('app')!;
const content = h('main', { id: 'content', role: 'tabpanel' });
const progressText = h('span', { role: 'status' });
const progressBar = h('progress', { max: '100', 'aria-label': 'Progress' });
const progressRow = h('div', { class: 'progress', hidden: true }, progressBar, progressText, h('button', { type: 'button', onClick: () => state.job?.abort() }, 'Cancel'));

// Looked up per call, because the sample host of `npm run dev` is installed after this line runs.
const dataverse = (): typeof window.dataverseAPI => window.dataverseAPI;
/** Everything except the gateway only gets read operations. */
const host = (): ReadOnlyHost => dataverse();
const gateway = dataverseGateway({
    fetchXmlQuery: (...args) => dataverse().fetchXmlQuery(...args),
    queryData: (...args) => dataverse().queryData(...args),
    getEntityMetadata: (...args) => dataverse().getEntityMetadata(...args),
    update: (...args) => dataverse().update(...args),
    delete: (...args) => dataverse().delete(...args),
});
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function notify(title: string, body: string, type: 'info' | 'success' | 'warning' | 'error'): Promise<void> {
    try {
        await window.toolboxAPI.utils.showNotification({ title, body, type });
    } catch {
        // A failed notification must not break the action it reports.
    }
}

/** One job at a time: starting a new one cancels the old one, whose results are then dropped. */
async function run(work: (signal: AbortSignal, progress: Progress) => Promise<void>): Promise<void> {
    if (state.executing) return;
    state.job?.abort();
    const job = new AbortController();
    state.job = job;
    state.error = null;
    const progress: Progress = (percent, text) => {
        if (state.job !== job) return;
        progressBar.value = percent;
        progressText.textContent = text;
    };
    progress(0, 'Connecting...');
    render();
    try {
        await work(job.signal, progress);
    } catch (e) {
        if (state.job === job && !(e instanceof CancelledError)) state.error = message(e);
    } finally {
        if (state.job === job) {
            state.job = null;
            render();
        }
    }
}

async function refreshDashboard(signal: AbortSignal, progress: Progress): Promise<void> {
    const dashboard = await loadDashboard(host(), { solutionId: state.solution?.id ?? null, periodDays: state.periodDays, auditedFlows: state.audit?.flows ?? null }, signal, progress);
    throwIfCancelled(signal);
    state.dashboard = dashboard;
}

async function connect(): Promise<void> {
    if (state.executing) {
        // The change being made finishes and is reported; the rest is skipped.
        state.job?.abort();
        await state.executing;
    }
    state.approved.clear();
    state.ticked.clear();
    Object.assign(state, { repairMode: false, plan: null });
    await run(async (signal, progress) => {
        Object.assign(state, { dashboard: null, audit: null, solution: null, solutions: [], environmentId: null, selectedFlow: null, tab: 'dashboard' });
        const connection = await window.toolboxAPI.connections.getActiveConnection();
        throwIfCancelled(signal);
        state.connection = connection;
        render();
        if (!connection) return;
        progress(3, 'Loading solutions...');
        const [solutions, environmentId] = await Promise.all([getSolutions(host(), signal), getEnvironmentId(host())]);
        throwIfCancelled(signal);
        Object.assign(state, { solutions, environmentId });
        render();
        await refreshDashboard(signal, progress);
    });
}

const audit = (): Promise<void> =>
    run(async (signal, progress) => {
        const { connection, solution } = state;
        if (!connection) return;
        const request = {
            environmentName: connection.name,
            environmentUrl: connection.url,
            toolVersion: __TOOL_VERSION__,
            solution,
            readHealth: () => readConnectionHealth(connection, state.environmentId, window.powerplatformAPI as PowerPlatformAPI.API | undefined),
        };
        const snapshot = await runAuditOn(host(), request, signal, (p, t) => progress(p * 0.7, t));
        throwIfCancelled(signal);
        state.audit = snapshot;
        render();
        // The dashboard uses the audit to explain flows that are On but never start.
        await refreshDashboard(signal, (p, t) => progress(70 + p * 0.3, t));
    });

function changeScope(solutionId: string): void {
    state.solution = state.solutions.find((s) => s.id === solutionId) ?? null;
    // Results from another scope would be misleading.
    state.ticked.clear();
    Object.assign(state, { audit: null, dashboard: null, selectedFlow: null });
    void run(refreshDashboard);
}

async function openFlow(workflowId: string): Promise<void> {
    if (!state.environmentId) {
        await notify('No link available', 'This environment did not return its environment ID, so the flow cannot be opened from here.', 'warning');
        return;
    }
    try {
        await window.toolboxAPI.utils.openInConnectionBrowser(`https://make.powerautomate.com/environments/${encodeURIComponent(state.environmentId)}/flows/${workflowId}/details`);
    } catch (e) {
        await notify('Could not open the flow', message(e), 'error');
    }
}

/** ToolBox blocks ordinary links, so the website opens through its API. */
async function openWebsite(): Promise<void> {
    try {
        await window.toolboxAPI.utils.openInConnectionBrowser(__TOOL_WEBSITE__);
    } catch {
        await notify('Could not open the website', __TOOL_WEBSITE__, 'warning');
    }
}
const websiteLink = (label: string): HTMLElement => h('button', { type: 'button', class: 'link', title: __TOOL_WEBSITE__, onClick: () => void openWebsite() }, label);

// ---- Changes

async function enableRepair(): Promise<void> {
    const { connection } = state;
    if (!connection) return;
    const yes = await ask(
        'Turn on repair mode?',
        [
            h('p', {}, `You can then plan changes in ${connection.name} (${connection.environment}).`),
            h('p', {}, 'Turning it on changes nothing by itself. Every change is checked first and needs your approval.'),
        ],
        'Turn on repair mode',
    );
    if (!yes || state.connection !== connection) return;
    state.repairMode = true;
    render();
}

/** Shows a plan and checks it against live data. Read-only. */
async function openPlan(plan: RepairPlan): Promise<void> {
    if (state.executing) return;
    state.approved.clear();
    Object.assign(state, { plan, tab: 'repair' });
    await run(async (signal, progress) => {
        await preflight(plan, state.audit, gateway, signal, (done) => progress((100 * done) / plan.items.length, `Checking... ${done}/${plan.items.length}`));
    });
}

const HEALTH_LABEL: Record<HealthState, string> = { Connected: 'Working', Error: 'Not working', NoStatus: 'Not checked', NotVisible: 'Not checked', NotChecked: 'Not checked' };

async function chooseConnection(reference: ConnectionReference): Promise<void> {
    const snapshot = state.audit;
    if (!snapshot) return;
    const candidates = rebindCandidates(snapshot, reference);
    if (candidates.length === 0) {
        await notify('No other connection found', 'The tool knows no other connection for this connector. Create one in Power Automate, use it in a connection reference, and run the audit again.', 'info');
        return;
    }
    const select = h('select', { 'aria-label': 'New connection' }, ...candidates.map((c, i) => h('option', { value: String(i) }, `${HEALTH_LABEL[c.health]}: ${c.displayName ? `${c.displayName}, ` : ''}${c.connectionId} (${c.usedBy.length > 0 ? `used by ${c.usedBy.slice(0, 3).join(', ')}${c.usedBy.length > 3 ? ` and ${c.usedBy.length - 3} more` : ''}` : 'not used by a reference'})`)));
    const yes = await ask(
        'Change connection',
        [h('p', {}, `Choose another connection for '${reference.logicalName}'. All flows that use this reference are affected.`), select, h('p', { class: 'muted spaced' }, '"Not checked" means the tool does not know whether the connection still signs in.')],
        'Add to plan and check',
    );
    if (yes && state.audit === snapshot) await openPlan(createPlan(snapshot, [planRebind(snapshot, reference, candidates[Number(select.value)])]));
}

function executePlan(): void {
    const { plan, connection } = state;
    if (!plan || !connection || !state.repairMode || state.executing || state.job) return;
    const approved = new Set(state.approved);
    const job = new AbortController();
    state.job = job;
    state.error = null;
    state.executing = (async () => {
        await window.toolboxAPI.preventClose().catch(() => false);
        try {
            const result = await execute(plan, approved, gateway, {
                toolVersion: __TOOL_VERSION__,
                signal: job.signal,
                onProgress: (done, total, text) => {
                    progressBar.value = (100 * done) / total;
                    progressText.textContent = `${done + 1} of ${total}: ${text}`;
                },
            });
            // Always kept, also when cancelled or disconnected: this is the record of what changed.
            state.executions.unshift(result);
            state.approved.clear();
            state.ticked.clear();
            state.plan = null;
        } catch (e) {
            state.error = `The changes stopped unexpectedly. Run the audit to see the current state. ${message(e)}`;
        } finally {
            await window.toolboxAPI.releasePreventClose().catch(() => false);
        }
    })().then(() => {
        const cancelled = job.signal.aborted;
        Object.assign(state, { job: null, executing: null });
        render();
        // The audit is out of date now. After a cancel or a connection change the user decides what's next.
        if (!cancelled) void audit();
    });
    progressBar.value = 0;
    progressText.textContent = 'Making changes...';
    render();
}

const repairActions = (): RepairActions => ({
    repairMode: state.repairMode,
    busy: state.job !== null,
    enableRepair: () => void enableRepair(),
    approved: state.approved,
    setAllowUnverified: (allow) => {
        if (!state.plan) return;
        state.plan.allowUnverified = allow;
        state.approved.clear();
        for (const item of state.plan.items) item.status = decide(item, allow);
        render();
    },
    recheck: () => state.plan && void openPlan(state.plan),
    execute: executePlan,
    discard: () => {
        state.plan = null;
        state.approved.clear();
        render();
    },
    rollback: (execution) => void openPlan(planRollback(execution)),
    save: (e, format) => void saveText(`flow-health-changes-${stamp(e.startedUtc)}.${format}`, format === 'csv' ? executionCsv(e) : JSON.stringify(e, null, 2)),
});

async function chooseBaseline(): Promise<void> {
    try {
        const path = await window.toolboxAPI.fileSystem.selectPath({ type: 'file', title: 'Choose an audit snapshot', filters: [{ name: 'Audit snapshot', extensions: ['json'] }] });
        if (!path) return;
        state.baseline = readSnapshot(await window.toolboxAPI.fileSystem.readText(path));
        render();
    } catch (e) {
        await notify('Could not use this file', message(e), 'error');
    }
}

const compareActions = (): CompareActions => ({
    busy: state.job !== null,
    useCurrent: () => {
        state.baseline = state.audit;
        render();
    },
    chooseFile: () => void chooseBaseline(),
    clear: () => {
        state.baseline = null;
        render();
    },
    runAudit: () => void audit(),
    save: (differences) => {
        if (state.audit && state.baseline) void saveText(`flow-health-differences-${stamp(state.audit.capturedOnUtc)}.csv`, differencesCsv(state.baseline, state.audit, differences));
    },
});

const actions = {
    openFlow: (id) => void openFlow(id),
    showFlow: (id) => {
        state.selectedFlow = id;
        state.tab = 'flows';
        render();
        content.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'center' });
    },
    copy: (text) => {
        window.toolboxAPI.utils.copyToClipboard(text).then(
            () => notify('Copied', text, 'success'),
            (e) => notify('Could not copy', message(e), 'error'),
        );
    },
    runAudit: () => void audit(),
    enableRepair: () => void enableRepair(),
    ticked: state.ticked,
    planFlows: (flows, desired) => state.audit && void openPlan(createPlan(state.audit, planFlowStates(state.audit, flows, desired))),
    planTriggers: (flows) => state.audit && void openPlan(createPlan(state.audit, planTriggerRepairs(flows))),
    planRebind: (reference) => void chooseConnection(reference),
    get repairMode() {
        return state.repairMode;
    },
    get busy() {
        return state.job !== null;
    },
} satisfies Actions;

const stamp = (iso: string): string => iso.slice(0, 16).replace(/[-:T]/g, '');

async function saveText(name: string, text: string): Promise<void> {
    const extension = name.slice(name.lastIndexOf('.') + 1);
    try {
        const path = await window.toolboxAPI.fileSystem.saveFile(name, text, [{ name: extension.toUpperCase(), extensions: [extension] }]);
        if (path) await notify('Report saved', path, 'success');
    } catch (e) {
        await notify('Could not save the report', message(e), 'error');
    }
}

async function save(kind: string): Promise<void> {
    const snapshot = state.audit;
    if (!snapshot) return;
    const [name, text, extension] = {
        findings: ['findings', findingsCsv(snapshot), 'csv'],
        inventory: ['inventory', inventoryCsv(snapshot), 'csv'],
        snapshot: ['snapshot', snapshotJson(snapshot), 'json'],
    }[kind] as [string, string, string];
    await saveText(`flow-health-${name}-${stamp(snapshot.capturedOnUtc)}.${extension}`, text);
}

function header(): HTMLElement {
    const busy = state.job !== null;
    const option = (value: string, label: string, selected: boolean): HTMLElement => h('option', { value, selected }, label);
    const { connection } = state;
    return h(
        'header',
        {},
        h(
            'div',
            { class: 'title' },
            h('img', { class: 'logo', src: './icons/icon.svg', alt: '', width: '32', height: '32' }),
            h('h1', {}, 'Flow Health & Repair Center'),
            websiteLink('by 365solution'),
            connection ? h('span', { class: `environment environment-${connection.environment.toLowerCase()}`, title: connection.url }, `${connection.name} (${connection.environment})`) : h('span', { class: 'muted' }, 'Not connected'),
            h('span', { class: `read-only ${state.repairMode ? 'repair-on' : ''}` }, state.repairMode ? 'Repair mode' : 'Read-only'),
            connection && !state.repairMode && h('button', { type: 'button', onClick: actions.enableRepair }, 'Turn on repair mode...'),
            state.repairMode &&
                h(
                    'button',
                    {
                        type: 'button',
                        disabled: state.executing !== null,
                        onClick: () => {
                            state.repairMode = false;
                            render();
                        },
                    },
                    'Back to read-only',
                ),
        ),
        connection &&
            h(
                'div',
                { class: 'controls' },
                h(
                    'label',
                    {},
                    'Scope',
                    h(
                        'select',
                        { disabled: state.executing !== null, onChange: (e: Event) => changeScope((e.target as HTMLSelectElement).value) },
                        option('', 'All cloud flows', !state.solution),
                        ...state.solutions.map((s) => option(s.id, `${s.friendlyName} (${s.version})`, s.id === state.solution?.id)),
                    ),
                ),
                h(
                    'label',
                    {},
                    'Period',
                    h(
                        'select',
                        {
                            disabled: state.executing !== null,
                            onChange: (e: Event) => {
                                state.periodDays = Number((e.target as HTMLSelectElement).value);
                                void run(refreshDashboard);
                            },
                        },
                        ...[1, 7, 14, 28].map((d) => option(String(d), d === 1 ? 'Last 24 hours' : `Last ${d} days`, d === state.periodDays)),
                    ),
                ),
                h('button', { type: 'button', disabled: busy, onClick: () => void run(refreshDashboard) }, 'Refresh'),
                h('button', { type: 'button', class: 'primary', disabled: busy, onClick: actions.runAudit }, state.audit ? 'Run audit again' : 'Run audit'),
                h(
                    'select',
                    {
                        'aria-label': 'Export',
                        disabled: !state.audit,
                        title: state.audit ? undefined : 'Run an audit first',
                        onChange: (e: Event) => {
                            const select = e.target as HTMLSelectElement;
                            void save(select.value);
                            select.value = '';
                        },
                    },
                    h('option', { value: '', selected: true }, 'Export...'),
                    h('option', { value: 'findings' }, 'Findings (CSV)'),
                    h('option', { value: 'inventory' }, 'Flow inventory (CSV)'),
                    h('option', { value: 'snapshot' }, 'Audit snapshot (JSON)'),
                ),
            ),
    );
}

function tabs(): HTMLElement {
    const counts: Partial<Record<Tab, number>> = state.audit ? { findings: state.audit.findings.length, flows: state.audit.flows.length, connections: state.audit.connectionReferences.length } : {};
    const list: HTMLElement = h(
        'div',
        {
            class: 'tabs',
            role: 'tablist',
            onKeydown: (e: KeyboardEvent) => {
                const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                if (!step) return;
                const index = TABS.findIndex(([id]) => id === state.tab);
                state.tab = TABS[(index + step + TABS.length) % TABS.length][0];
                render();
                document.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus();
            },
        },
        ...TABS.map(([id, label]) =>
            h(
                'button',
                {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': String(id === state.tab),
                    'aria-controls': 'content',
                    tabindex: id === state.tab ? '0' : '-1',
                    onClick: () => {
                        state.tab = id;
                        render();
                    },
                },
                counts[id] === undefined ? label : `${label} (${counts[id]})`,
            ),
        ),
    );
    return list;
}

function view(): HTMLElement {
    const { connection, dashboard, audit: snapshot, tab, job } = state;
    if (!connection) return h('div', { class: 'placeholder' }, h('p', {}, job ? 'Connecting...' : 'Connect to a Dataverse environment in ToolBox to start.'));
    if (tab === 'dashboard') {
        if (dashboard) return dashboardView(dashboard, buildAttention(dashboard, snapshot), snapshot, actions);
        return h('div', { class: 'placeholder' }, h('p', {}, job ? 'Loading the dashboard...' : 'The dashboard is not loaded. Click Refresh to try again.'));
    }
    if (tab === 'compare') return compareView(state.baseline, snapshot, compareActions());
    if (tab === 'repair') return repairView(state.plan, state.executions, repairActions());
    if (!snapshot) return job ? h('div', { class: 'placeholder' }, h('p', {}, 'Working...')) : needsAudit(actions, tab);
    if (tab === 'findings') return findingsView(snapshot, actions);
    if (tab === 'flows') return flowsView(snapshot, actions, state.selectedFlow);
    if (tab === 'connections') return connectionsView(snapshot, actions);
    return triggersView(snapshot, actions);
}

function render(): void {
    progressRow.hidden = state.job === null;
    content.replaceChildren(view());
    root.replaceChildren(
        header(),
        progressRow,
        ...(state.error ? [h('div', { class: 'error', role: 'alert' }, h('strong', {}, 'Something went wrong. '), state.error)] : []),
        tabs(),
        content,
        h(
            'footer',
            { class: 'muted' },
            h('span', {}, `Version ${__TOOL_VERSION__}`, state.dashboard ? `. Dashboard loaded ${formatDate(state.dashboard.refreshed)}` : ''),
            h('span', {}, `By ${__TOOL_AUTHOR__}, `, websiteLink(new URL(__TOOL_WEBSITE__).host)),
        ),
    );
}

async function applyTheme(): Promise<void> {
    try {
        document.documentElement.dataset.theme = await window.toolboxAPI.utils.getCurrentTheme();
    } catch {
        // Without a theme from ToolBox the page follows the operating system.
    }
}

async function start(): Promise<void> {
    // Sample data for `npm run dev`. Removed from the published build.
    if (import.meta.env.DEV && !window.toolboxAPI) (await import('../dev/sample-host')).install();
    render();
    window.toolboxAPI.events.on((_event, payload) => {
        if (payload.event === 'settings:updated') void applyTheme();
        if (payload.event.startsWith('connection:')) void onConnectionEvent();
    });
    await applyTheme();
    await connect();
}

/** Connection events also fire for other connections, so only react when ours really changed. */
async function onConnectionEvent(): Promise<void> {
    const current = await window.toolboxAPI.connections.getActiveConnection().catch(() => null);
    if (current?.id !== state.connection?.id || current?.url !== state.connection?.url) await connect();
}

void start();
