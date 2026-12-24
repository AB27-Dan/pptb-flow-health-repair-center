import type { FlowRunSummary, RunBucket, RunStatistics } from '../core/models';
import { formatNumber, h, s } from './dom';

const SERIES = [
    { key: 'succeeded', label: 'Succeeded', css: 'series-ok' },
    { key: 'failed', label: 'Failed', css: 'series-failed' },
    { key: 'other', label: 'Cancelled or running', css: 'series-other' },
] as const;

const value = (b: RunBucket, key: (typeof SERIES)[number]['key']): number => (key === 'other' ? b.cancelled + b.other : b[key]);

function niceMax(max: number): number {
    if (max <= 4) return 4;
    const power = 10 ** Math.floor(Math.log10(max));
    return [1, 2, 4, 5, 8, 10].map((m) => m * power).find((m) => m >= max)!;
}

/** Stacked columns per day or hour, with a tooltip per column and the same numbers as a table. */
export function runsChart(stats: RunStatistics): HTMLElement {
    const [width, height, left, right, top, bottom] = [640, 200, 44, 8, 10, 24];
    const plot = { w: width - left - right, h: height - top - bottom };
    const { buckets } = stats;
    const max = niceMax(Math.max(...buckets.map((b) => b.succeeded + b.failed + b.cancelled + b.other)));
    const y = (v: number): number => top + plot.h - (v / max) * plot.h;
    const slot = plot.w / buckets.length;
    const bar = Math.min(24, slot * 0.7);
    const every = Math.ceil(buckets.length / 8);
    const label = (d: Date): string => (stats.hourly ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));

    const tooltip = h('div', { class: 'tooltip', hidden: true });
    const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Runs per ${stats.hourly ? 'hour' : 'day'}: ${stats.succeeded} succeeded, ${stats.failed} failed` });
    for (const tick of [0, max / 4, max / 2, (3 * max) / 4, max].filter(Number.isInteger)) {
        svg.append(s('line', { x1: left, x2: width - right, y1: y(tick), y2: y(tick), class: 'grid' }), s('text', { x: left - 6, y: y(tick) + 4, 'text-anchor': 'end' }, formatNumber(tick)));
    }
    buckets.forEach((b, i) => {
        const x = left + i * slot + (slot - bar) / 2;
        const parts = SERIES.map((d) => ({ ...d, n: value(b, d.key) })).filter((d) => d.n > 0);
        const group = s('g', {});
        let base = 0;
        parts.forEach((p, index) => {
            const isTop = index === parts.length - 1;
            const [y0, y1] = [y(base), y(base + p.n)];
            // A 2px gap separates segments, but a small count must still be visible.
            const barHeight = Math.max(1.5, y0 - y1 - (index > 0 ? 2 : 0));
            const r = isTop ? Math.min(4, barHeight, bar / 2) : 0;
            group.append(
                s('path', { class: p.css, d: `M${x} ${y1 + barHeight}V${y1 + r}Q${x} ${y1} ${x + r} ${y1}H${x + bar - r}Q${x + bar} ${y1} ${x + bar} ${y1 + r}V${y1 + barHeight}Z` }),
            );
            base += p.n;
        });
        const show = (): void => {
            tooltip.replaceChildren(h('strong', {}, label(b.start)), ...SERIES.map((d) => h('div', {}, h('span', { class: `key ${d.css}` }), `${d.label}: ${formatNumber(value(b, d.key))}`)));
            tooltip.hidden = false;
            const position = ((i + 0.5) * slot + left) / width;
            tooltip.style.left = `${position * 100}%`;
            tooltip.style.transform = `translateX(${position < 0.2 ? '0' : position > 0.8 ? '-100%' : '-50%'})`;
        };
        group.append(s('rect', { x: left + i * slot, y: top, width: slot, height: plot.h, class: 'hit', onMouseenter: show, onMouseleave: () => (tooltip.hidden = true) }));
        svg.append(group);
        if (i % every === 0) svg.append(s('text', { x: left + (i + 0.5) * slot, y: height - 6, 'text-anchor': 'middle' }, label(b.start)));
    });

    return h(
        'div',
        { class: 'chart' },
        h('div', { class: 'legend' }, ...SERIES.map((d) => h('span', {}, h('span', { class: `key ${d.css}` }), d.label))),
        h('div', { class: 'plot' }, svg as unknown as Node, tooltip),
        h(
            'details',
            {},
            h('summary', {}, 'Show as table'),
            h(
                'table',
                {},
                h('thead', {}, h('tr', {}, h('th', {}, stats.hourly ? 'Hour' : 'Day'), ...SERIES.map((d) => h('th', { class: 'numeric' }, d.label)))),
                h('tbody', {}, ...buckets.map((b) => h('tr', {}, h('td', {}, label(b.start)), ...SERIES.map((d) => h('td', { class: 'numeric' }, formatNumber(value(b, d.key))))))),
            ),
        ),
    );
}

/** Horizontal bars: the flows with most failed runs. */
export function failingFlows(flows: FlowRunSummary[], onOpen: (workflowId: string) => void): HTMLElement {
    const top = flows.filter((f) => f.failed > 0).slice(0, 6);
    if (top.length === 0) return h('p', { class: 'muted' }, 'No failed runs in this period.');
    const max = top[0].failed;
    return h(
        'ul',
        { class: 'bars' },
        ...top.map((f) =>
            h(
                'li',
                {},
                h(
                    'button',
                    { type: 'button', class: 'bar-row', title: `${f.flowName}: ${f.failed} of ${f.runs} runs failed`, onClick: () => onOpen(f.workflowId) },
                    h('span', { class: 'bar-name' }, f.flowName),
                    h('span', { class: 'bar-track' }, h('span', { class: 'bar-fill series-failed', style: `width:${Math.max(1, (f.failed / max) * 100)}%` })),
                    h('span', { class: 'bar-value' }, formatNumber(f.failed)),
                ),
            ),
        ),
    );
}
