import { connectorName } from './models';

/** Absent from the list means the signed-in account can't see it: it may still exist, so that is not an error. */
export type HealthState = 'Connected' | 'Error' | 'NoStatus' | 'NotVisible' | 'NotChecked';

export interface ListedConnection {
    id: string;
    connector: string | null;
    displayName: string | null;
    state: 'Connected' | 'Error' | 'NoStatus';
    detail: string;
}
export interface ConnectionHealth {
    /** Null when the list was not read. */
    connections: ListedConnection[] | null;
    note: string;
}
export const NOT_CHECKED: ConnectionHealth = {
    connections: null,
    note: "Not checked. Turn on Power Platform API access for this connection in ToolBox (it needs your own Entra app's client ID), then run the audit again.",
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Microsoft documents this list without a status. Statuses are used when the service returns them;
 * otherwise the state is unknown, never healthy. Only the fields below are kept.
 */
export function parseConnections(response: unknown): ConnectionHealth {
    const value = obj(response).value;
    if (!Array.isArray(value)) return { connections: null, note: 'Not checked. The Power Platform API gave an answer the tool does not recognise.' };
    const connections = value.flatMap((item): ListedConnection[] => {
        const id = text(obj(item).name);
        if (!id) return [];
        const p = obj(obj(item).properties);
        const statuses = Array.isArray(p.statuses) ? p.statuses.map(obj).filter((s) => text(s.status)) : [];
        const bad = statuses.find((s) => text(s.status)!.toLowerCase() !== 'connected');
        const error = obj(bad?.error);
        return [
            {
                id,
                connector: connectorName(text(p.apiId) ?? text(obj(p.api).id)),
                displayName: text(p.displayName),
                state: statuses.length === 0 ? 'NoStatus' : bad ? 'Error' : 'Connected',
                detail: bad ? (text(error.message) ?? text(error.code) ?? text(bad.status)!).slice(0, 300) : '',
            },
        ];
    });
    const known = connections.filter((c) => c.state !== 'NoStatus').length;
    const partial = text(obj(response).nextLink) ?? text(obj(response)['@odata.nextLink']) ? ' The list was not complete.' : '';
    return {
        connections,
        note: known === 0 ? `Not checked. The Power Platform API listed ${connections.length} connections without a sign-in status.${partial}` : `Checked ${known} of ${connections.length} connections your account can see.${partial}`,
    };
}

export const findConnection = (health: ConnectionHealth, id: string | null | undefined): ListedConnection | undefined => {
    const wanted = id?.trim().toLowerCase();
    return wanted ? health.connections?.find((c) => c.id.toLowerCase() === wanted) : undefined;
};

/** False when no connection had a status: then nothing can be said about any of them. */
export const healthKnown = (health: ConnectionHealth): boolean => health.connections?.some((c) => c.state !== 'NoStatus') ?? false;

export const healthOf = (health: ConnectionHealth, id: string | null | undefined): HealthState => (!healthKnown(health) ? 'NotChecked' : (findConnection(health, id)?.state ?? 'NotVisible'));
