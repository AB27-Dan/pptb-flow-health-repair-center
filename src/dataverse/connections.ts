import { NOT_CHECKED, parseConnections, type ConnectionHealth } from '../core/health';

/** Reads the connections of the environment through ToolBox. Only used when the user enabled that API for the connection. */
export async function readConnectionHealth(connection: ToolBoxAPI.Connection, environmentId: string | null, api: PowerPlatformAPI.API | undefined): Promise<ConnectionHealth> {
    if (!connection.enabledForPowerPlatformAPI || !api) return NOT_CHECKED;
    if (!environmentId) return { connections: null, note: 'Not checked. This environment did not return its environment ID.' };
    try {
        return parseConnections(await api.Connectivity.Get(`environments/${encodeURIComponent(environmentId)}/connections?api-version=2024-10-01`));
    } catch (e) {
        return { connections: null, note: `Not checked. The Power Platform API refused the request; the Entra app needs the Connectivity.Connections.Read permission. ${(e as Error).message}` };
    }
}
