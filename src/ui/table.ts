import { h, type Child } from './dom';

export interface Column<T> {
    title: string;
    cell: (row: T) => Child;
    /** Value to sort by. Columns without one can't be sorted. */
    sort?: (row: T) => string | number;
    width?: string;
    numeric?: boolean;
}

interface Options<T> {
    label: string;
    columns: Column<T>[];
    rows: T[];
    key: (row: T) => string;
    /** Text the search box looks in. */
    search: (row: T) => string;
    detail: (row: T) => HTMLElement;
    empty: string;
    /** Extra controls placed next to the search box. */
    controls?: HTMLElement[];
    selected?: string | null;
    /** Adds tick boxes. The set outlives the table, so ticks survive redraws. */
    ticks?: { set: Set<string>; onChange: () => void };
}

const PAGE = 300;

/** Searchable, sortable list with a detail pane for the selected row. */
export function masterDetail<T>(options: Options<T>): HTMLElement {
    const { columns, rows, key } = options;
    let query = '';
    let sort: { index: number; descending: boolean } | null = null;
    let limit = PAGE;
    let selected = options.selected ?? null;

    const count = h('span', { class: 'muted', role: 'status' });
    const body = h('tbody');
    const more = h('div', { class: 'more' });
    const detail = h('aside', { class: 'detail', 'aria-label': 'Details' });
    const { ticks } = options;
    const tick = (keys: string[], on: boolean): void => {
        keys.forEach((k) => (on ? ticks!.set.add(k) : ticks!.set.delete(k)));
        draw();
        ticks!.onChange();
    };
    let shown: T[] = [];
    const headers = columns.map((c, index) => {
        const sortable = c.sort && h('button', { class: 'sort', type: 'button', onClick: () => toggleSort(index) }, c.title);
        return h('th', { scope: 'col', style: c.width ? `width:${c.width}` : undefined, class: c.numeric ? 'numeric' : undefined }, sortable ?? c.title);
    });
    const search = h('input', {
        type: 'search',
        placeholder: 'Search',
        'aria-label': `Search ${options.label}`,
        onInput: (e: Event) => {
            query = (e.target as HTMLInputElement).value.trim().toLowerCase();
            limit = PAGE;
            draw();
        },
    });

    function toggleSort(index: number): void {
        sort = { index, descending: sort?.index === index ? !sort.descending : false };
        headers.forEach((th, i) => (i === index ? th.setAttribute('aria-sort', sort!.descending ? 'descending' : 'ascending') : th.removeAttribute('aria-sort')));
        draw();
    }

    function select(row: T, element: HTMLElement): void {
        selected = key(row);
        body.querySelectorAll('[aria-selected=true]').forEach((r) => r.setAttribute('aria-selected', 'false'));
        element.setAttribute('aria-selected', 'true');
        detail.replaceChildren(options.detail(row));
        detail.scrollTop = 0;
    }

    function draw(): void {
        let visible = query ? rows.filter((r) => options.search(r).toLowerCase().includes(query)) : rows;
        if (sort) {
            const { index, descending } = sort;
            const value = columns[index].sort!;
            visible = [...visible].sort((a, b) => {
                const [x, y] = [value(a), value(b)];
                const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
                return descending ? -order : order;
            });
        }
        shown = visible;
        count.textContent = visible.length === rows.length ? `${rows.length} shown` : `${visible.length} of ${rows.length} shown`;
        let selectedRow: T | null = null;
        body.replaceChildren(
            ...visible.slice(0, limit).map((row) => {
                const isSelected = key(row) === selected;
                if (isSelected) selectedRow = row;
                const element: HTMLElement = h(
                    'tr',
                    {
                        tabindex: '0',
                        'aria-selected': String(isSelected),
                        onClick: () => select(row, element),
                        onKeydown: (e: KeyboardEvent) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                select(row, element);
                            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                e.preventDefault();
                                ((e.key === 'ArrowDown' ? element.nextElementSibling : element.previousElementSibling) as HTMLElement | null)?.focus();
                            }
                        },
                    },
                    ticks &&
                        h(
                            'td',
                            { class: 'tick', onClick: (e: Event) => e.stopPropagation(), onKeydown: (e: Event) => e.stopPropagation() },
                            h('input', {
                                type: 'checkbox',
                                checked: ticks.set.has(key(row)),
                                'aria-label': `Tick ${options.search(row).slice(0, 80)}`,
                                onChange: (e: Event) => {
                                    if ((e.target as HTMLInputElement).checked) ticks.set.add(key(row));
                                    else ticks.set.delete(key(row));
                                    ticks.onChange();
                                },
                            }),
                        ),
                    ...columns.map((c) => h('td', { class: c.numeric ? 'numeric' : undefined }, c.cell(row))),
                );
                return element;
            }),
        );
        if (visible.length === 0) body.append(h('tr', { class: 'empty' }, h('td', { colspan: columns.length + (ticks ? 1 : 0) }, rows.length === 0 ? options.empty : 'Nothing matches the search.')));
        more.replaceChildren(
            ...(visible.length > limit
                ? [
                      h(
                          'button',
                          {
                              type: 'button',
                              onClick: () => {
                                  limit += PAGE;
                                  draw();
                              },
                          },
                          `Show more (${visible.length - limit} left)`,
                      ),
                  ]
                : []),
        );
        detail.replaceChildren(selectedRow ? options.detail(selectedRow) : h('p', { class: 'muted' }, 'Select a row to see the details.'));
    }

    draw();
    return h(
        'div',
        { class: 'master-detail' },
        h('div', { class: 'list' }, h('div', { class: 'toolbar' }, search, ...(options.controls ?? []), count,
            ticks && h('button', { type: 'button', onClick: () => tick(shown.map(key), true) }, 'Tick all shown'),
            ticks && h('button', { type: 'button', onClick: () => tick([...ticks.set], false) }, 'Untick all')), h('div', { class: 'scroll' }, h('table', { 'aria-label': options.label }, h('thead', {}, h('tr', {}, ticks && h('th', { class: 'tick', 'aria-label': 'Ticked' }), ...headers)), body), more)),
        detail,
    );
}
