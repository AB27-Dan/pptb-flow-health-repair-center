import {
    accessModeName,
    connectorName,
    isUnlicensedOrAdministrative,
    messageName,
    ownerState,
    type ConnectionReference,
    type Finding,
    type FindingStatus,
    type Flow,
    type FlowReferenceUsage,
    type Severity,
    type TriggerRegistration,
} from './models';
import { findConnection, healthOf, NOT_CHECKED, type ConnectionHealth } from './health';
import { isAlwaysFalse } from './parser';

export class AuditContext {
    private readonly references = new Map<string, ConnectionReference>();
    private readonly registrations = new Map<string, TriggerRegistration[]>();

    constructor(
        readonly flows: Flow[],
        readonly connectionReferences: ConnectionReference[],
        /** False when only one solution is audited. */
        readonly isFullEnvironment: boolean,
        readonly triggerRegistrations: TriggerRegistration[] = [],
        readonly triggersChecked = false,
        readonly health: ConnectionHealth = NOT_CHECKED,
    ) {
        for (const r of connectionReferences) {
            const key = r.logicalName.toLowerCase();
            if (key && !this.references.has(key)) this.references.set(key, r);
        }
        for (const r of triggerRegistrations) {
            if (r.workflowId) this.registrations.set(r.workflowId, [...(this.registrations.get(r.workflowId) ?? []), r]);
        }
    }

    findReference(name: string | null): ConnectionReference | undefined {
        return name ? this.references.get(name.trim().toLowerCase()) : undefined;
    }
    registrationsFor(workflowId: string): TriggerRegistration[] {
        return this.registrations.get(workflowId) ?? [];
    }
    unlinkedRegistrationsOn(table: string): TriggerRegistration[] {
        return this.triggerRegistrations.filter((r) => !r.workflowId && r.entityName?.toLowerCase() === table.toLowerCase());
    }
}

export interface AuditRule {
    id: string;
    title: string;
    evaluate(context: AuditContext): Finding[];
}

interface Draft {
    severity: Severity;
    status?: FindingStatus;
    flow?: Flow;
    reference?: string;
    /** Makes the finding unique within a flow when there is no connection reference. */
    subject?: string;
    title?: string;
    description: string;
    action: string;
    evidence?: Record<string, string | null | undefined>;
}

function rule(id: string, title: string, evaluate: (context: AuditContext) => Iterable<Draft>): AuditRule {
    return {
        id,
        title,
        evaluate: (context) =>
            [...evaluate(context)].map((d) => ({
                // Stable across audits, so the same problem keeps the same id.
                id: `${id}|${d.flow?.workflowId ?? '-'}|${(d.subject || d.reference || '-').toLowerCase()}`,
                ruleId: id,
                severity: d.severity,
                status: d.status ?? 'Confirmed',
                workflowId: d.flow?.workflowId ?? null,
                flowName: d.flow?.name ?? null,
                referenceName: d.reference ?? null,
                title: d.title ?? title,
                description: d.description,
                recommendedAction: d.action,
                evidence: Object.fromEntries(Object.entries(d.evidence ?? {}).filter((e): e is [string, string] => !!e[1])),
            })),
    };
}

function* referenceUsages(c: AuditContext): Generator<[Flow, FlowReferenceUsage]> {
    for (const flow of c.flows) for (const usage of flow.references) if (usage.kind === 'ConnectionReference') yield [flow, usage];
}
const onFlows = (c: AuditContext): Flow[] => c.flows.filter((f) => f.state === 'On');

const FIX_STEPS =
    'Turn the flow off. Delete its trigger registration (callbackregistration) if it is still there. ' +
    'Turn the flow on while signed in as an active, licensed account (ideally a service account). ' +
    'Then check that exactly one registration exists, owned by that account, and test with a new row.';

const registrationEvidence = (r: TriggerRegistration): Record<string, string | null> => ({
    registrationId: r.id,
    table: r.entityName,
    registrationOwner: r.ownerName,
    ownerState: ownerState(r),
    registeredOn: r.modifiedOn ? r.modifiedOn.toISOString().slice(0, 10) : null,
});

export const RULES: AuditRule[] = [
    rule('FHRC001', 'Missing connection reference', function* (c) {
        for (const [flow, u] of referenceUsages(c)) {
            if (c.findReference(u.connectionReferenceLogicalName)) continue;
            yield {
                severity: 'Critical',
                flow,
                reference: u.connectionReferenceLogicalName!,
                description: `The flow definition uses connection reference '${u.connectionReferenceLogicalName}' for connector '${u.apiName}', but no connection reference with that logical name exists in this environment.`,
                action: 'Import or create the connection reference (usually by importing the solution that contains it), or update the flow to use an existing reference.',
                evidence: { definitionKey: u.definitionKey, referenceRecordFound: 'false', apiName: u.apiName },
            };
        }
    }),
    rule('FHRC002', 'Connection reference has no connection', function* (c) {
        for (const [flow, u] of referenceUsages(c)) {
            const r = c.findReference(u.connectionReferenceLogicalName);
            if (!r || r.connectionId?.trim()) continue;
            yield {
                severity: 'High',
                flow,
                reference: r.logicalName,
                description: `Connection reference '${r.logicalName}' exists but no connection is assigned to it. The flow cannot run until it is bound.`,
                action: 'Assign a valid connection to the reference (Solutions > Connection references, or a deployment settings file).',
                evidence: { connectionId: '(empty)', connectorId: r.connectorId },
            };
        }
    }),
    rule('FHRC003', 'Connector mismatch', function* (c) {
        for (const [flow, u] of referenceUsages(c)) {
            const r = c.findReference(u.connectionReferenceLogicalName);
            const actual = r ? connectorName(r.connectorId) : null;
            if (!r || !actual || !u.apiName || actual.toLowerCase() === u.apiName.toLowerCase()) continue;
            yield {
                severity: 'High',
                flow,
                reference: r.logicalName,
                description: `The flow expects connector '${u.apiName}' but connection reference '${r.logicalName}' is for connector '${actual}'.`,
                action: 'Point the flow at a connection reference for the correct connector. Do not rebind this reference: other flows may depend on it.',
                evidence: { flowApiName: u.apiName, referenceConnectorId: r.connectorId },
            };
        }
    }),
    rule('FHRC004', 'Connection does not work', function* (c) {
        for (const [flow, u] of referenceUsages(c)) {
            const r = c.findReference(u.connectionReferenceLogicalName);
            if (!r || healthOf(c.health, r.connectionId) !== 'Error') continue;
            const detail = findConnection(c.health, r.connectionId)!.detail;
            yield {
                severity: 'Critical',
                flow,
                reference: r.logicalName,
                description: `The connection behind '${r.logicalName}' reports an error: ${detail}`,
                action: 'Fix the connection (sign in to it again in Power Automate), or give the reference a working connection in the Connections tab.',
                evidence: { connectionId: r.connectionId, error: detail },
            };
        }
    }),
    rule('FHRC005', 'Flow is not running', function* (c) {
        for (const flow of c.flows) {
            if (flow.state === 'Off') {
                yield {
                    severity: 'Info',
                    flow,
                    title: 'Flow is turned off',
                    description: 'The flow is turned off. This can be intentional.',
                    action: 'Confirm that the flow is meant to be off in this environment.',
                    evidence: { statecode: '0' },
                };
            } else if (flow.state === 'Suspended') {
                yield {
                    severity: 'Warning',
                    flow,
                    title: 'Flow is suspended',
                    description: 'The flow is suspended. Power Automate suspends flows, for example, after a data policy (DLP) violation or repeated failures.',
                    action: 'Check the flow in Power Automate for the suspension reason before turning it back on.',
                    evidence: { statecode: '2' },
                };
            }
        }
    }),
    rule('FHRC006', 'Flow owner is disabled', function* (c) {
        for (const flow of c.flows.filter((f) => f.ownerIsDisabled === true)) {
            yield {
                severity: 'Warning',
                flow,
                description: `The flow is owned by '${flow.ownerName}', whose user account is disabled.`,
                action: 'Assign an active owner (preferably a service account or application user) and check that connections still work.',
                evidence: { ownerType: flow.ownerType, ownerIsDisabled: 'true' },
            };
        }
    }),
    rule('FHRC008', 'Connection reference not used by any cloud flow', function* (c) {
        // With a solution filter most references look unused by the filtered flows: that would be noise.
        if (!c.isFullEnvironment) return;
        // If a definition could not be read, "unused" can't be proven.
        const allParsed = c.flows.every((f) => f.definitionLoaded && !f.definitionError);
        const used = new Set([...referenceUsages(c)].map(([, u]) => u.connectionReferenceLogicalName!.toLowerCase()));
        for (const r of c.connectionReferences) {
            if (!r.logicalName || used.has(r.logicalName.toLowerCase())) continue;
            yield {
                severity: 'Info',
                status: allParsed ? 'Confirmed' : 'Unverified',
                reference: r.logicalName,
                description: `No audited cloud flow uses connection reference '${r.logicalName}'. It may still be used by canvas apps or by flows the tool could not read.`,
                action: 'Check canvas apps and solution dependencies before removing it.',
                evidence: { connectorId: r.connectorId, allDefinitionsParsed: String(allParsed) },
            };
        }
    }),
    rule('FHRC009', 'Flow definition could not be analysed', function* (c) {
        for (const flow of c.flows) {
            if (flow.definitionLoaded && !flow.definitionError) continue;
            yield {
                severity: 'Warning',
                status: 'NotChecked',
                flow,
                description: flow.definitionError || 'The flow definition was not loaded.',
                action: 'Open the flow in Power Automate to check that it is valid. Connector checks were skipped for this flow.',
                evidence: { definitionLoaded: String(flow.definitionLoaded) },
            };
        }
    }),
    rule('FHRC010', 'Connection could not be checked', function* (c) {
        const used = new Set([...referenceUsages(c)].map(([, u]) => u.connectionReferenceLogicalName!.toLowerCase()));
        for (const r of c.connectionReferences) {
            const state = healthOf(c.health, r.connectionId);
            if (!r.connectionId?.trim() || !used.has(r.logicalName.toLowerCase()) || (state !== 'NotVisible' && state !== 'NoStatus')) continue;
            yield {
                severity: 'Unknown',
                status: 'NotChecked',
                reference: r.logicalName,
                description:
                    state === 'NotVisible'
                        ? `The connection behind '${r.logicalName}' is not in the list your account can see. It may belong to someone else, or it may be deleted.`
                        : `The connection behind '${r.logicalName}' was listed without a sign-in status.`,
                action: 'Ask the owner of the connection to check it in Power Automate, or connect with an account that can see it.',
                evidence: { connectionId: r.connectionId },
            };
        }
    }),
    rule('FHRC013', 'Embedded connection instead of connection reference', function* (c) {
        for (const flow of c.flows) {
            for (const u of flow.references.filter((r) => r.kind === 'EmbeddedConnection')) {
                yield {
                    severity: 'Warning',
                    flow,
                    subject: u.definitionKey,
                    description: `Connector '${u.apiName}' is bound to an embedded connection rather than a connection reference. It will not be re-bound automatically when the solution is deployed to another environment.`,
                    action: 'Edit the flow in a solution and switch the connector to a connection reference.',
                    evidence: { definitionKey: u.definitionKey, apiName: u.apiName },
                };
            }
        }
    }),
    rule('FHRC014', 'Connection reference is inactive', function* (c) {
        for (const [flow, u] of referenceUsages(c)) {
            const r = c.findReference(u.connectionReferenceLogicalName);
            if (!r || r.isActive) continue;
            yield {
                severity: 'High',
                flow,
                reference: r.logicalName,
                description: `Connection reference '${r.logicalName}' is inactive.`,
                action: 'Activate the connection reference or switch the flow to an active one.',
                evidence: { referenceStateCode: '1' },
            };
        }
    }),
    rule('FHRC015', 'Unrecognised connector binding', function* (c) {
        for (const flow of c.flows) {
            for (const u of flow.references.filter((r) => r.kind === 'Unknown')) {
                yield {
                    severity: 'Unknown',
                    status: 'NotChecked',
                    flow,
                    subject: u.definitionKey,
                    description: `Connector entry '${u.definitionKey}' has neither a connection reference nor an embedded connection the tool recognises.`,
                    action: 'Inspect the flow manually. If this is a valid format, please report it so the parser can support it.',
                    evidence: { definitionKey: u.definitionKey, apiName: u.apiName },
                };
            }
        }
    }),
    rule('FHRC016', 'Trigger is not registered', function* (c) {
        if (!c.triggersChecked) return;
        for (const flow of onFlows(c)) {
            if (!flow.trigger || c.registrationsFor(flow.workflowId).length > 0) continue;
            const table = flow.trigger.tableName;
            const unlinked = c.unlinkedRegistrationsOn(table).length;
            const evidence = { table, event: messageName(flow.trigger.message) };
            if (unlinked === 0) {
                yield {
                    severity: 'Critical',
                    flow,
                    subject: 'trigger',
                    description: `The flow is On and triggers on table '${table}', but Dataverse has no trigger registration for it, so it can't start. This happens when a registration is deleted or isn't recreated after a solution import.`,
                    action: 'Turn the flow off and on again (as an active, licensed account), then check that a registration exists and test with a new row.',
                    evidence,
                };
            } else {
                yield {
                    severity: 'Warning',
                    status: 'Unverified',
                    flow,
                    subject: 'trigger',
                    title: 'Trigger registration not found by name',
                    description: `No trigger registration is named after this flow. ${unlinked} registration(s) on table '${table}' use an older name format the tool can't link to a flow; one of them may belong to this flow.`,
                    action: "Check the Triggers tab for the registrations on this table. If the flow doesn't run, turn it off and on again as an active, licensed account.",
                    evidence: { ...evidence, unlinkedRegistrations: String(unlinked) },
                };
            }
        }
    }),
    rule('FHRC017', 'Trigger owned by a disabled user', function* (c) {
        if (!c.triggersChecked) return;
        for (const flow of onFlows(c)) {
            for (const r of c.registrationsFor(flow.workflowId).filter((x) => x.ownerIsDisabled === true)) {
                yield {
                    severity: 'Critical',
                    flow,
                    subject: r.id,
                    description: `The flow's trigger registration on table '${r.entityName}' belongs to '${r.ownerName}', whose account is disabled. Dataverse can't deliver events through it, so the flow doesn't start. Changing the flow owner doesn't fix this: the registration keeps its own owner.`,
                    action: FIX_STEPS,
                    evidence: registrationEvidence(r),
                };
            }
        }
    }),
    rule('FHRC018', 'Trigger owned by an unlicensed or administrative account', function* (c) {
        if (!c.triggersChecked) return;
        for (const flow of onFlows(c)) {
            for (const r of c.registrationsFor(flow.workflowId).filter(isUnlicensedOrAdministrative)) {
                yield {
                    severity: 'High',
                    flow,
                    subject: r.id,
                    description: `The flow's trigger registration on table '${r.entityName}' belongs to '${r.ownerName}' (${ownerState(r)}). Such registrations can stop delivering events without any error: the flow stays On, but never runs.`,
                    action: FIX_STEPS + ' Turning the flow off and on alone may not be enough here, because the old registration stays while its owner is enabled.',
                    evidence: registrationEvidence(r),
                };
            }
        }
    }),
    rule('FHRC019', 'Duplicate trigger registrations', function* (c) {
        if (!c.triggersChecked) return;
        for (const flow of onFlows(c)) {
            const all = c.registrationsFor(flow.workflowId);
            if (all.length < 2) continue;
            yield {
                severity: 'Warning',
                flow,
                subject: 'trigger',
                description: `The flow has ${all.length} active trigger registrations, so one change can start it ${all.length} times (duplicate records, double emails).`,
                action: 'Turn the flow off, delete all its trigger registrations, then turn it on again so that exactly one is created.',
                evidence: { registrations: all.map((r) => `${r.id} (${r.ownerName})`).join(', ') },
            };
        }
    }),
    rule('FHRC020', "Trigger only fires for one user's rows", function* (c) {
        for (const flow of onFlows(c)) {
            if (!flow.trigger) continue;
            const r = c.registrationsFor(flow.workflowId).find((x) => x.scope === 1);
            if (flow.trigger.scope !== 1 && !r) continue;
            yield {
                severity: 'Info',
                flow,
                subject: 'trigger-scope',
                description: `The trigger's scope is User: only rows on table '${flow.trigger.tableName}' owned by ${r?.ownerName ?? 'the user who turned the flow on'} start the flow. Rows created by other users or integrations never do.`,
                action: "If the flow should run for everyone's rows, set the trigger's Scope to Organization.",
                evidence: { table: flow.trigger.tableName, scope: 'User' },
            };
        }
    }),
    rule('FHRC021', 'Trigger condition is always false', function* (c) {
        for (const flow of onFlows(c)) {
            const condition = flow.triggerConditions.find(isAlwaysFalse);
            if (!condition) continue;
            yield {
                severity: 'High',
                flow,
                subject: 'trigger-condition',
                description: `The trigger condition '${condition}' can never be true, so the flow never starts. Skipped trigger checks don't appear as runs.`,
                action: "Open the trigger's Settings > Trigger conditions and fix or remove the condition.",
                evidence: { condition },
            };
        }
    }),
    rule('FHRC022', 'Flow owner has no licence', function* (c) {
        for (const flow of onFlows(c)) {
            const applies =
                flow.ownerType === 'systemuser' && flow.ownerIsDisabled !== true && !flow.ownerIsApplicationUser && flow.ownerAccessMode !== 4 && flow.ownerIsLicensed === false;
            if (!applies) continue;
            yield {
                severity: 'Warning',
                status: 'Unverified',
                flow,
                description: `The owner '${flow.ownerName}' has no licence in this environment. Automated and scheduled flows run on their owner's licence; a premium flow whose owner has no Premium licence is slowed down and turned off after 14 days.`,
                action: 'Give the owner a Power Automate Premium licence, assign a Process licence to the flow, or change the owner to a licensed service account.',
                evidence: { ownerIsLicensed: 'false', ownerAccessMode: accessModeName(flow.ownerAccessMode) },
            };
        }
    }),
];
