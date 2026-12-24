import { describeItem, type CheckOutcome, type Execution, type ItemStatus, type RepairItem, type RepairPlan, type ResultStatus } from '../core/repair';
import { badge, formatDate, h } from './dom';
import { button, section } from './views';

export interface RepairActions {
    repairMode: boolean;
    busy: boolean;
    enableRepair: () => void;
    /** Ticked items of the current plan. Nothing is ticked by default. */
    approved: Set<string>;
    setAllowUnverified: (allow: boolean) => void;
    recheck: () => void;
    execute: () => void;
    discard: () => void;
    rollback: (execution: Execution) => void;
    save: (execution: Execution, format: 'csv' | 'json') => void;
}

const ITEM: Record<ItemStatus, [string, string]> = { Ready: ['OK', 'Ready'], Blocked: ['Critical', 'Blocked'], NeedsReview: ['Warning', 'Needs review'], Planned: ['Unknown', 'Not checked yet'] };
const CHECK: Record<CheckOutcome, string> = { Passed: 'OK', Warning: 'Warning', Failed: 'Critical', NotChecked: 'Unknown' };
const RESULT: Record<ResultStatus, string> = { Succeeded: 'OK', Failed: 'Critical', Uncertain: 'Warning', Skipped: 'None' };

export function repairView(plan: RepairPlan | null, executions: Execution[], a: RepairActions): HTMLElement {
    return h(
        'div',
        { class: 'fill' },
        plan ? planSection(plan, a) : intro(a),
        ...executions.map((e) => executionSection(e, a)),
    );
}

const intro = (a: RepairActions): HTMLElement =>
    section(
        'Make a change',
        h('p', { class: 'note' }, 'Turn flows on or off from the Flows tab, or give a connection reference another connection from the Connections tab. Each change is checked against live data first, and nothing happens until you approve it here.'),
        !a.repairMode && h('div', { class: 'actions spaced' }, button('Turn on repair mode...', a.enableRepair)),
    );

function planSection(plan: RepairPlan, a: RepairActions): HTMLElement {
    const ready = plan.items.filter((i) => i.status === 'Ready');
    const environment = h('input', { type: 'checkbox', disabled: a.busy, onChange: () => update() });
    const go = h('button', { type: 'button', class: 'primary', onClick: a.execute });
    const boxes = new Map<string, HTMLInputElement>();
    const update = (): void => {
        const count = ready.filter((i) => a.approved.has(i.id)).length;
        go.textContent = count === 1 ? 'Make 1 change' : `Make ${count} changes`;
        go.disabled = a.busy || !a.repairMode || count === 0 || !environment.checked;
    };
    const tickAll = (on: boolean): void => {
        ready.forEach((i) => {
            if (on) a.approved.add(i.id);
            else a.approved.delete(i.id);
            boxes.get(i.id)!.checked = on;
        });
        update();
    };
    const row = (item: RepairItem): HTMLElement => {
        const box = h('input', {
            type: 'checkbox',
            checked: a.approved.has(item.id) && item.status === 'Ready',
            disabled: a.busy || item.status !== 'Ready',
            'aria-label': `Approve: ${describeItem(item)}`,
            onChange: () => {
                if (box.checked) a.approved.add(item.id);
                else a.approved.delete(item.id);
                update();
            },
        });
        boxes.set(item.id, box);
        const warnings = item.checks.filter((c) => c.outcome !== 'Passed');
        return h(
            'li',
            { class: 'plan-item' },
            box,
            h(
                'div',
                {},
                h('div', { class: 'plan-title' }, h('strong', {}, describeItem(item)), badge(...ITEM[item.status])),
                item.action === 'Rebind' && h('p', {}, `From ${item.before || '(none)'} to ${item.after}`),
                ...warnings.map((c) => h('p', { class: 'check' }, badge(CHECK[c.outcome], `${c.name}: ${c.detail}`))),
                h('details', {}, h('summary', {}, `All ${item.checks.length} checks`), ...item.checks.map((c) => h('p', { class: 'check' }, badge(CHECK[c.outcome], c.detail ? `${c.name}: ${c.detail}` : c.name)))),
            ),
        );
    };
    const items = h('ul', { class: 'plan' }, ...plan.items.map(row));
    const allow = h('input', { type: 'checkbox', checked: plan.allowUnverified, disabled: a.busy, onChange: (e: Event) => a.setAllowUnverified((e.target as HTMLInputElement).checked) });
    update();
    return section(
        `Planned changes in ${plan.environmentName}`,
        h('p', { class: 'muted' }, `${ready.length} of ${plan.items.length} can be made. Tick the ones you approve. They run in this order, one at a time, and each is checked afterwards.`),
        h('div', { class: 'toolbar spaced' }, h('button', { type: 'button', disabled: a.busy || ready.length === 0, onClick: () => tickAll(true) }, 'Tick all ready'), h('button', { type: 'button', disabled: a.busy, onClick: () => tickAll(false) }, 'Untick all'), h('button', { type: 'button', disabled: a.busy, onClick: a.recheck }, 'Check again'), h('button', { type: 'button', disabled: a.busy, onClick: a.discard }, 'Discard plan')),
        items,
        plan.items.some((i) => i.action === 'Rebind') && h('label', { class: 'confirm' }, allow, 'Allow connections whose sign-in was not checked. This is recorded in the report.'),
        h('label', { class: 'confirm' }, environment, `Yes, change the environment ${plan.environmentName} (${plan.environmentUrl}).`),
        h('div', { class: 'actions spaced' }, a.repairMode ? go : button('Turn on repair mode...', a.enableRepair)),
    );
}

function executionSection(e: Execution, a: RepairActions): HTMLElement {
    const count = (status: ResultStatus): number => e.items.filter((i) => i.status === status).length;
    const reversible = e.items.some((i) => i.status === 'Succeeded' && (i.action !== 'Rebind' || i.before !== ''));
    return section(
        `Result: ${count('Succeeded')} succeeded, ${count('Failed')} failed, ${count('Uncertain')} uncertain, ${count('Skipped')} skipped`,
        h('p', { class: 'muted' }, `${e.environmentName}, ${formatDate(new Date(e.completedUtc))}, by ${e.executedBy}. Results are kept until you close the tool, so save a report if you need one.`),
        h('ul', { class: 'plan' }, ...e.items.map((i) => h('li', { class: 'plan-item' }, h('span'), h('div', {}, h('div', { class: 'plan-title' }, h('strong', {}, describeItem(i)), badge(RESULT[i.status], i.status)), h('p', {}, i.message))))),
        h(
            'div',
            { class: 'actions spaced' },
            button('Save report (CSV)', () => a.save(e, 'csv')),
            button('Save report (JSON)', () => a.save(e, 'json')),
            reversible && h('button', { type: 'button', disabled: a.busy, onClick: () => a.rollback(e) }, 'Plan a rollback...'),
        ),
    );
}
