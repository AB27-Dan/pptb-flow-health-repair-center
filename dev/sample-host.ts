import type { Row } from '../src/dataverse/client';

/** Invented data for `npm run dev`: one flow for each problem the tool explains. Not part of the package. */
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FORMATTED = '@OData.Community.Display.V1.FormattedValue';
const ago = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

const USERS: Row[] = [
    { systemuserid: id(901), fullname: 'Flow Service Account', isdisabled: false, islicensed: true, accessmode: 0 },
    { systemuserid: id(902), fullname: 'Former Colleague', isdisabled: true, islicensed: false, accessmode: 0 },
    { systemuserid: id(903), fullname: 'Admin Only', isdisabled: false, islicensed: false, accessmode: 1 },
];

interface Sample {
    name: string;
    children?: number[];
    state?: number;
    status?: number;
    owner?: number;
    table?: string;
    reference?: string;
    registrationOwner?: number;
    /** Failed and total runs per day. */
    runs?: [number, number];
    error?: [string, string];
    definition?: string;
}
const nested = (code: string, text: string): [string, string] => ['ActionFailed', JSON.stringify({ code: 'ActionFailed', message: JSON.stringify({ error: { code, message: text } }) })];

const FLOWS: Sample[] = [
    { name: 'Create case from email', table: 'email', registrationOwner: 0, runs: [0, 30] },
    { name: 'Sync contacts to newsletter', runs: [9, 10], error: nested('Unauthorized', 'The access token has expired.') },
    { name: 'Approve purchase order', state: 2, status: 3 },
    { name: 'Post won deals to Teams', state: 2, status: 2 },
    { name: 'Handle new notes', table: 'annotation', registrationOwner: 2 },
    { name: 'Notify account owner', table: 'account', registrationOwner: 1 },
    { name: 'Archive attachments', table: 'annotation' },
    { name: 'Nightly price import', state: 0, runs: [2, 2], error: ['ActionTimedOut', 'The operation timed out after 120 seconds.'] },
    { name: 'Update SharePoint site', reference: 'sample_missing' },
    { name: 'Forward complaints', reference: 'sample_expired' },
    { name: 'Send welcome email', reference: 'sample_unbound', state: 0 },
    { name: 'Weekly sales report', owner: 1, runs: [0, 1] },
    { name: 'Create follow-up tasks', runs: [1, 14], error: ['NotFound', 'Resource not found (404)'] },
    { name: 'Broken definition', definition: '{ not json' },
    { name: 'DEPRECATED Old lead routing', state: 0 },
    { name: 'Child: Convert currency', state: 0 },
    { name: 'Parent: Send invoices', state: 0, children: [16] },
    { name: 'Create case from chat', state: 0, table: 'chat' },
];

const definition = (f: Sample): string =>
    f.definition ??
    JSON.stringify({
        properties: {
            connectionReferences: { shared_office365: { connection: { connectionReferenceLogicalName: f.reference ?? 'sample_outlook' }, api: { name: 'shared_office365' } } },
            definition: {
                triggers: f.table
                    ? {
                          When_a_row_is_added: {
                              inputs: {
                                  host: { apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
                                  parameters: { 'subscriptionRequest/message': 1, 'subscriptionRequest/entityname': f.table, 'subscriptionRequest/scope': 4 },
                              },
                          },
                      }
                    : { Recurrence: { type: 'Recurrence' } },
                actions: Object.fromEntries((f.children ?? []).map((n) => [`Run_${n}`, { type: 'Workflow', inputs: { host: { workflowReferenceName: id(n) } } }])),
            },
        },
    });

const owned = (n: number): Row => ({
    _ownerid_value: USERS[n].systemuserid,
    [`_ownerid_value${FORMATTED}`]: USERS[n].fullname,
    '_ownerid_value@Microsoft.Dynamics.CRM.lookuplogicalname': 'systemuser',
    'owneruser.isdisabled': USERS[n].isdisabled,
    'owneruser.islicensed': USERS[n].islicensed,
    'owneruser.accessmode': USERS[n].accessmode,
});

/** Changes made while trying out repair mode, kept until the page is reloaded. */
const changes = new Map<string, Row>();
const deleted = new Set<string>();
/** Flows turned on again: they get a new trigger registration if the old one is gone. */
const renewed = new Set<string>();

const tables: Record<string, () => Row[]> = {
    solution: () => [{ solutionid: id(800), uniquename: 'SampleSolution', friendlyname: 'Sample solution', version: '1.0.0.0', ismanaged: false }],
    workflow: () =>
        FLOWS.map((f, i) => ({
            workflowid: id(i + 1),
            name: f.name,
            statecode: f.state ?? 1,
            statuscode: f.status ?? 2,
            modifiedon: ago(60),
            ismanaged: false,
            clientdata: definition(f),
            suspensionreasondetails: f.status === 3 ? 'Policy "Business data only" blocks this combination of connectors.' : null,
            ...owned(f.owner ?? 0),
        })),
    solutioncomponent: () => FLOWS.map((_, i) => ({ objectid: id(i + 1), 'sol.uniquename': 'SampleSolution' })),
    connectionreference: () => [
        { connectionreferenceid: id(701), connectionreferencelogicalname: 'sample_outlook', connectorid: '/providers/Microsoft.PowerApps/apis/shared_office365', connectionid: 'sample-connection', statecode: 0 },
        { connectionreferenceid: id(702), connectionreferencelogicalname: 'sample_unbound', connectorid: '/providers/Microsoft.PowerApps/apis/shared_office365', statecode: 0 },
        { connectionreferenceid: id(704), connectionreferencelogicalname: 'sample_expired', connectorid: '/providers/Microsoft.PowerApps/apis/shared_office365', connectionid: 'sample-shared', statecode: 0 },
        { connectionreferenceid: id(703), connectionreferencelogicalname: 'sample_unused', connectorid: '/providers/Microsoft.PowerApps/apis/shared_sql', connectionid: 'sample-sql', statecode: 0 },
    ],
    callbackregistration: () =>
        FLOWS.flatMap((f, i) =>
            (f.registrationOwner === undefined || deleted.has(id(600 + i))) && !renewed.has(id(i + 1))
                ? []
                : [{ callbackregistrationid: renewed.has(id(i + 1)) && (f.registrationOwner === undefined || deleted.has(id(600 + i))) ? id(650 + i) : id(600 + i), name: `${id(i + 1)}:MTA`, entityname: f.table, sdkmessagename: 'Create', scope: 4, modifiedon: ago(60), ...owned(renewed.has(id(i + 1)) ? 0 : (f.registrationOwner ?? 0)) }],
        ),
    systemuser: () => USERS,
    flowrun: () =>
        FLOWS.flatMap((f, i) => {
            const [failed, total] = f.runs ?? [0, 0];
            return Array.from({ length: 28 }, (_, day) =>
                Array.from({ length: total }, (_, n) => ({
                    name: `run-${i}-${day}-${n}`,
                    _workflow_value: id(i + 1),
                    starttime: ago(day + 0.02 + (total - n) / (total + 2)),
                    status: n >= total - failed ? 'Failed' : 'Succeeded',
                    errorcode: n >= total - failed ? f.error?.[0] : undefined,
                    errormessage: n >= total - failed ? f.error?.[1] : undefined,
                })),
            ).flat();
        }),
};

export function install(): void {
    let saved = '';
    const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
    Object.assign(window, {
        dataverseAPI: {
            fetchXmlQuery: async (xml: string) => {
                await wait();
                const rows = tables[/<entity name='(\w+)'/.exec(xml)![1]]().map((r) => ({ ...r, ...changes.get(String(r.workflowid ?? r.connectionreferenceid)) }));
                const wanted = xml.startsWith("<fetch top='1'>") ? /attribute='(\w+)' operator='eq' value='([0-9a-f-]{36})'/.exec(xml) : null;
                return { value: wanted ? rows.filter((r) => (r as Row)[wanted[1]] === wanted[2]) : rows, '@Microsoft.Dynamics.CRM.morerecords': false };
            },
            queryData: async (query: string) => {
                await wait();
                if (query === 'WhoAmI()') return { OrganizationId: id(1000), UserId: id(new URLSearchParams(location.search).has('admin') ? 903 : 901) };
                if (query.includes('RetrievePrincipalAccess')) return { AccessRights: 'ReadAccess, WriteAccess, DeleteAccess' };
                return query.startsWith('RetrieveCurrentOrganization') ? { Detail: { EnvironmentId: 'sample-environment' } } : { value: [{ rowcount: 312 }] };
            },
            delete: async (_table: string, key: string) => {
                await wait();
                deleted.add(key);
            },
            update: async (_table: string, key: string, values: Row) => {
                await wait();
                if (FLOWS[Number(key.slice(-12)) - 1]?.name.startsWith('DEPRECATED')) throw new Error('0x80060467: The flow could not be turned on because its connection is not valid.');
                changes.set(key, { ...changes.get(key), ...values });
                if (values.statecode === 1) renewed.add(key);
            },
            getEntityMetadata: async (name: string) => ({ EntitySetName: `${name}s`, PrimaryIdAttribute: `${name}id` }),
        },
        powerplatformAPI: {
            Connectivity: {
                Get: async () => ({
                    value: [
                        ['sample-connection', 'Service mailbox', 'office365', { status: 'Connected' }],
                        ['sample-shared', 'Shared mailbox', 'office365', { status: 'Error', error: { code: 'Unauthorized', message: 'The sign-in has expired.' } }],
                    ].map(([name, displayName, connector, status]) => ({ name, properties: { displayName, apiId: `/providers/Microsoft.PowerApps/apis/shared_${connector}`, statuses: [status] } })),
                }),
            },
        },
        toolboxAPI: {
            connections: { getActiveConnection: async () => ({ id: 'sample', name: 'Sample data', url: 'https://sample.example', environment: 'Dev', enabledForPowerPlatformAPI: true }) },
            utils: {
                getCurrentTheme: async () => (new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light'),
                showNotification: async (n: { title: string; body: string }) => console.info(n.title, n.body),
                copyToClipboard: async () => undefined,
                openInConnectionBrowser: async (url: string) => console.info('Open', url),
            },
            // The last saved file can be opened again, to try out Compare.
            fileSystem: { saveFile: async (name: string, text: string) => ((saved = text), name), selectPath: async () => (saved ? 'sample.json' : null), readText: async () => saved },
            preventClose: async () => true,
            releasePreventClose: async () => true,
            events: { on: () => undefined },
        },
    });
}
