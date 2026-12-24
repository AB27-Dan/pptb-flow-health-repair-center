export type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/**
 * Creates an element. Text always goes in as text nodes, never as HTML, so names and error
 * messages that come from the environment can't inject markup.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    apply(element, props);
    append(element, children);
    return element;
}

export function s(tag: string, props: Props = {}, ...children: Child[]): SVGElement {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    apply(element, props);
    append(element, children);
    return element;
}

function apply(element: Element, props: Props): void {
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
        else element.setAttribute(key, value === true ? '' : String(value));
    }
}
function append(element: Element, children: Child[]): void {
    for (const child of children) if (child !== null && child !== undefined && child !== false) element.append(child);
}

export const formatDate = (d: Date | null): string => (d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const formatNumber = (n: number): string => n.toLocaleString();

const ICONS: Record<string, string> = { Critical: '●', High: '▲', Warning: '◆', Info: 'ℹ', Unknown: '?', OK: '✓' };

/** A status is always an icon plus a word, never colour alone. */
export const badge = (level: string, label = level): HTMLElement =>
    h('span', { class: `badge badge-${level.toLowerCase()}` }, h('span', { 'aria-hidden': 'true', class: 'badge-icon' }, ICONS[level] ?? '•'), label);

/** Shows "label: value" pairs, leaving out empty values. */
export function facts(entries: [string, Child][]): HTMLElement {
    return h('dl', { class: 'facts' }, ...entries.filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}
