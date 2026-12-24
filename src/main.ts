import { buildAttention } from './core/attention';
import type { AuditSnapshot, Dashboard, Solution } from './core/models';
import { findingsCsv, inventoryCsv, snapshotJson } from './core/report';
import { CancelledError, throwIfCancelled, type ReadOnlyHost } from './dataverse/client';
import { getEnvironmentId, getSolutions } from './dataverse/queries';
import { audit as runAuditOn, loadDashboard, type Progress } from './dataverse/services';
import { formatDate, h } from './ui/dom';
import { dashboardView, findingsView, flowsView, needsAudit, triggersView, type Actions } from './ui/views';

type Tab = 'dashboard' | 'findings' | 'flows' | 'triggers';
const TABS: [Tab, string][] = [
    ['dashboard', 'Dashboard'],
    ['findings', 'Findings'],
    ['flows', 'Flows'],
    ['triggers', 'Triggers'],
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
};

const root = document.getElementById('app')!;
const content = h('main', { id: 'content', role: 'tabpanel' });
const progressText = h('span', { role: 'status' });
const progressBar = h('progress', { max: '100', 'aria-label': 'Progress' });
const progressRow = h('div', { class: 'progress', hidden: true }, progressBar, progressText, h('button', { type: 'button', onClick: () => state.job?.abort() }, 'Cancel'));

const host = (): ReadOnlyHost => window.dataverseAPI;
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

const connect = (): Promise<void> =>
    run(async (signal, progress) => {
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

const audit = (): Promise<void> =>
    run(async (signal, progress) => {
        const { connection, solution } = state;
        if (!connection) return;
        const snapshot = await runAuditOn(host(), { environmentName: connection.name, environmentUrl: connection.url, toolVersion: __TOOL_VERSION__, solution }, signal, (p, t) => progress(p * 0.7, t));
        throwIfCancelled(signal);
        state.audit = snapshot;
        render();
        // The dashboard uses the audit to explain flows that are On but never start.
        await refreshDashboard(signal, (p, t) => progress(70 + p * 0.3, t));
    });

function changeScope(solutionId: string): void {
    state.solution = state.solutions.find((s) => s.id === solutionId) ?? null;
    // Results from another scope would be misleading.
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

const actions: Actions = {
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
};

async function save(kind: string): Promise<void> {
    const snapshot = state.audit;
    if (!snapshot) return;
    const stamp = snapshot.capturedOnUtc.slice(0, 16).replace(/[-:T]/g, '');
    const [name, text, extension] = {
        findings: ['findings', findingsCsv(snapshot), 'csv'],
        inventory: ['inventory', inventoryCsv(snapshot), 'csv'],
        snapshot: ['snapshot', snapshotJson(snapshot), 'json'],
    }[kind] as [string, string, string];
    try {
        const path = await window.toolboxAPI.fileSystem.saveFile(`flow-health-${name}-${stamp}.${extension}`, text, [{ name: extension.toUpperCase(), extensions: [extension] }]);
        if (path) await notify('Report saved', path, 'success');
    } catch (e) {
        await notify('Could not save the report', message(e), 'error');
    }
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
            h('h1', {}, 'Flow Health & Repair Center'),
            connection ? h('span', { class: `environment environment-${connection.environment.toLowerCase()}`, title: connection.url }, `${connection.name} (${connection.environment})`) : h('span', { class: 'muted' }, 'Not connected'),
            h('span', { class: 'read-only', title: 'This version never changes anything in your environment.' }, 'Read-only'),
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
                        { onChange: (e: Event) => changeScope((e.target as HTMLSelectElement).value) },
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
    const counts: Partial<Record<Tab, number>> = state.audit ? { findings: state.audit.findings.length, flows: state.audit.flows.length } : {};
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
    if (!snapshot) return job ? h('div', { class: 'placeholder' }, h('p', {}, 'Working...')) : needsAudit(actions, tab);
    if (tab === 'findings') return findingsView(snapshot, actions);
    if (tab === 'flows') return flowsView(snapshot, actions, state.selectedFlow);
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
        h('footer', { class: 'muted' }, `Version ${__TOOL_VERSION__}`, state.dashboard ? `. Dashboard loaded ${formatDate(state.dashboard.refreshed)}` : ''),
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
