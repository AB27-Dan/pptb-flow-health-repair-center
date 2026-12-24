export type Row = Record<string, unknown>;

/** The read operations the tool uses. There are deliberately no write operations here. */
export type ReadOnlyHost = Pick<DataverseAPI.API, 'fetchXmlQuery' | 'queryData' | 'getEntityMetadata'>;

export class CancelledError extends Error {
    constructor() {
        super('Cancelled');
    }
}
export function throwIfCancelled(signal: AbortSignal): void {
    if (signal.aborted) throw new CancelledError();
}

export const xml = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** `in` condition for a list of ids. */
export const inCondition = (attribute: string, ids: string[]): string =>
    `<condition attribute='${attribute}' operator='in'>${ids.map((id) => `<value>${xml(id)}</value>`).join('')}</condition>`;

export function batches<T>(items: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
    return result;
}

export interface FetchOptions {
    signal: AbortSignal;
    pageSize?: number;
    maxRows?: number;
    onPage?: (rows: number) => void;
}

/** Runs a FetchXML query (given without paging attributes) and follows the paging cookie. */
export async function fetchAll(host: ReadOnlyHost, entity: string, options: FetchOptions): Promise<{ rows: Row[]; truncated: boolean }> {
    const { signal, pageSize = 5000, maxRows = Infinity, onPage } = options;
    const rows: Row[] = [];
    let cookie: string | null = null;
    for (let page = 1; ; page++) {
        throwIfCancelled(signal);
        const paging: string = cookie ? ` paging-cookie='${xml(cookie)}'` : '';
        const result = (await host.fetchXmlQuery(`<fetch count='${pageSize}' page='${page}'${paging}>${entity}</fetch>`)) as { value: Row[] } & Row;
        throwIfCancelled(signal);
        // One at a time: spreading a large page into push() can overflow the call stack.
        for (const row of result.value) rows.push(row);
        onPage?.(rows.length);

        const next = result['@Microsoft.Dynamics.CRM.fetchxmlpagingcookie'];
        const flag = result['@Microsoft.Dynamics.CRM.morerecords'];
        // Some hosts and tables leave out the flag; a cookie on a full page then means there is more.
        const more = flag === undefined ? !!next && result.value.length >= pageSize : flag === true || flag === 'true';
        if (rows.length >= maxRows) {
            const truncated = more || rows.length > maxRows;
            rows.length = Math.min(rows.length, maxRows);
            return { rows, truncated };
        }
        if (!more || result.value.length === 0) return { rows, truncated: false };
        cookie = readCookie(next);
    }
}

/** The annotation wraps the cookie in XML and URL-encodes it twice. */
export function readCookie(annotation: unknown): string | null {
    const encoded = typeof annotation === 'string' ? /pagingcookie="([^"]*)"/.exec(annotation)?.[1] : undefined;
    return encoded ? decodeURIComponent(decodeURIComponent(encoded)) : null;
}

export const str = (row: Row, key: string): string | null => (typeof row[key] === 'string' && row[key] !== '' ? (row[key] as string) : null);
export const num = (row: Row, key: string): number | null => (typeof row[key] === 'number' ? (row[key] as number) : null);
export const bool = (row: Row, key: string): boolean | null => (typeof row[key] === 'boolean' ? (row[key] as boolean) : null);
export function date(row: Row, key: string): Date | null {
    const text = str(row, key);
    const value = text ? new Date(text) : null;
    return value && !Number.isNaN(value.getTime()) ? value : null;
}
export const formatted = (row: Row, key: string): string | null => str(row, `${key}@OData.Community.Display.V1.FormattedValue`);
export const lookupType = (row: Row, key: string): string | null => str(row, `${key}@Microsoft.Dynamics.CRM.lookuplogicalname`);
