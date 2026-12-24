import { toGuid, type OwnerFacts } from '../core/models';
import type { RepairGateway } from '../core/repair';
import { num, str, xml, type ReadOnlyHost, type Row } from './client';
import { FLOW_STATES, getOrganizationAndUser, ownerFacts } from './queries';

type WriteHost = ReadOnlyHost & Pick<DataverseAPI.API, 'update'>;

/** The only file that writes to Dataverse. It can change a reference's connection and a flow's state, nothing else. */
export function dataverseGateway(host: WriteHost): RepairGateway {
    const row = async (entity: string, columns: string[], idColumn: string, id: string, extra = ''): Promise<Row | null> => {
        const attributes = columns.map((c) => `<attribute name='${c}' />`).join('');
        const result = await host.fetchXmlQuery(`<fetch top='1'><entity name='${entity}'>${attributes}<filter><condition attribute='${idColumn}' operator='eq' value='${xml(id)}' />${extra}</filter></entity></fetch>`);
        return result.value[0] ?? null;
    };
    return {
        organizationId: async () => (await getOrganizationAndUser(host)).organizationId,
        currentUser: async (): Promise<OwnerFacts> => {
            const { userId } = await getOrganizationAndUser(host);
            const user = await row('systemuser', ['fullname', 'isdisabled', 'islicensed', 'accessmode', 'applicationid'], 'systemuserid', userId);
            if (!user) throw new Error('Your user record could not be read.');
            return ownerFacts(user, '', userId, str(user, 'fullname'));
        },
        reference: async (id) => {
            const r = await row('connectionreference', ['connectorid', 'connectionid', 'statecode'], 'connectionreferenceid', id);
            return r && { connectorId: str(r, 'connectorid'), connectionId: str(r, 'connectionid')?.trim() ?? '', isActive: (num(r, 'statecode') ?? 0) === 0 };
        },
        flow: async (id) => {
            const r = await row('workflow', ['name', 'statecode'], 'workflowid', id, "<condition attribute='category' operator='eq' value='5' />");
            return r && { state: FLOW_STATES[num(r, 'statecode') ?? -1] ?? 'Unknown' };
        },
        canWrite: async (table, id) => {
            const { userId } = await getOrganizationAndUser(host);
            const target = encodeURIComponent(JSON.stringify({ '@odata.id': `${table}s(${guid(id)})` }));
            const result = (await host.queryData(`systemusers(${userId})/Microsoft.Dynamics.CRM.RetrievePrincipalAccess(Target=@target)?@target=${target}`)) as unknown as Row;
            const rights = str(result, 'AccessRights');
            if (rights === null) throw new Error('Dataverse did not return your access rights.');
            return rights.includes('WriteAccess');
        },
        bindReference: async (id, connectionId) => {
            if (!connectionId.trim()) throw new Error('A connection is required.');
            await host.update('connectionreference', guid(id), { connectionid: connectionId.trim() });
        },
        // On = Activated (1/2), Off = Draft (0/1).
        setFlowState: (id, state) => host.update('workflow', guid(id), state === 'On' ? { statecode: 1, statuscode: 2 } : { statecode: 0, statuscode: 1 }),
    };
}

function guid(value: string): string {
    const id = toGuid(value);
    if (!id) throw new Error(`Not a valid ID: ${value}`);
    return id;
}
