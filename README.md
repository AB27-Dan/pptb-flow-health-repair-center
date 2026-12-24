# Flow Health & Repair Center

A [Power Platform ToolBox](https://www.powerplatformtoolbox.com/) tool that explains why Power Automate cloud flows fail, stop, or never start.

It starts **read-only**. Nothing changes unless you turn on repair mode, tick each change and confirm the environment.

By **Abhishek Bhansali**, [365Solution](https://www.365solution.dk/).

## What it does

| Tab | What you see |
|---|---|
| Dashboard | One line that says how many flows need attention, then one row per flow: what is wrong and what to do. Finds flows suspended by a data policy (DLP), turned off after failures, failing now, or On but not triggering. |
| Findings | Results of the audit rules below, each with evidence and a recommended action. |
| Flows | Every flow with its owner, solutions, connectors, trigger, filters and findings. |
| Connections | Every connection reference, whether its connection works (when that can be checked), and which flows use it. |
| Compare | Differences in flows and connection references between two environments, such as UAT and production. |
| Repair | Turn flows on or off in bulk, give a connection reference another connection, or repair a flow's trigger. |
| Triggers | The hidden Dataverse registration behind each "When a row is added, modified or deleted" trigger, and whether its owner is disabled or unlicensed. |

Export findings and flow inventory as CSV, or the whole audit as JSON. Exports never contain flow definitions, tokens or callback URLs.

## Get started

1. Connect to a Dataverse environment in Power Platform ToolBox and open the tool. The dashboard loads by itself.
2. Click **Run audit** to add connection reference and trigger checks.

## Check connection sign-in (optional)

1. In Microsoft Entra, register an app for ToolBox and give it the delegated Power Platform API permission `Connectivity.Connections.Read`.
2. In ToolBox, edit the connection, enter the app's client ID and turn on Power Platform API access.
3. Run the audit. The Connections tab says how many connections were checked.

## Compare two environments

1. Run the audit in the first environment. In the Compare tab, use it as the baseline. You can also export it as an audit snapshot (JSON) and choose that file later.
2. Connect the tool to the second environment and run the audit with the same scope.
3. Open the Compare tab. Connection IDs are never compared, because they always differ.

Snapshots from the XrmToolBox edition can't be read.

## What this tool changes

Opening the tool, loading the dashboard and running an audit never change anything. These are the only changes it can make, and only after you turn on repair mode, approve each one and confirm the environment:

| Change | What is written | Way back |
|---|---|---|
| Turn flows on or off | The state of the flow | Plan a rollback |
| Change a connection | The connection of a connection reference. All flows that use it are affected | Plan a rollback, if the reference had a connection before |
| Repair a trigger | Turns the flow off, **deletes** its old trigger registrations if they are still there, and turns it on | None. The new registration belongs to your account |

Before you approve, the plan lists every affected flow or connection reference with the result of its checks.

## How changes are made

1. Turn on **repair mode**. It goes off again when you switch connection.
2. Tick flows in the Flows tab, choose **Change connection** in the Connections tab, or choose **Repair trigger** in the Triggers tab.
3. The tool checks every change against live data. A change is blocked if the environment is different, the record changed since the audit, you have no write access, or a flow has a High or Critical finding.
4. Tick the changes you approve and confirm the environment. Nothing is ticked for you.
5. Changes run one at a time. Each is written once, never retried, and read back. If the outcome is unclear it is reported as **Uncertain**.
6. Save the report, or plan a rollback. A rollback goes through the same checks.

Child flows are turned on before the flows that call them, and turned off after them. Whoever turns a flow on becomes the owner of its Dataverse trigger, so the tool warns when that account is unlicensed or administrative.

**Repairing a trigger** turns the flow off, deletes the old trigger registrations of that flow if they are still there, and turns the flow on again. The new registration belongs to the account you use, so the repair is blocked for an unlicensed or administrative account. Changes made to rows while the flow is off don't start it, and a trigger repair can't be rolled back. If a step fails, the tool tries to turn the flow on again and says so if it is still off.

The tool can only change a flow's on/off state, the connection of a connection reference, and a flow's trigger registration. It never edits flow definitions.

## How it differs from other tools

- It explains the cause in plain language, instead of listing flows or runs.
- It finds flows that are On but never start, by comparing runs with new rows in the table the flow watches.
- It checks who owns each trigger registration. This can differ from the flow owner, and is a common reason for flows that silently stop after someone leaves.
- When something could not be checked, it says so and never shows it as healthy.

## Audit rules

Rule numbers match the XrmToolBox edition.

| Rule | Condition | Severity |
|---|---|---|
| FHRC001 | Flow uses a connection reference that does not exist | Critical |
| FHRC002 | Connection reference has no connection | High |
| FHRC003 | Reference is for a different connector than the flow expects | High |
| FHRC004 | Connection reports a sign-in or other error | Critical |
| FHRC005 | Flow is suspended / off | Warning / Info |
| FHRC006 | Flow owner is a disabled user | Warning |
| FHRC007 | Differs from the baseline (Compare tab only) | varies |
| FHRC008 | Connection reference not used by any cloud flow (all-flows scope only) | Info |
| FHRC009 | Flow definition missing or unreadable | Warning |
| FHRC010 | Connection could not be checked | Unknown |
| FHRC013 | Embedded connection instead of a connection reference | Warning |
| FHRC014 | Connection reference is inactive | High |
| FHRC015 | Connector entry the tool does not recognise | Unknown |
| FHRC016 | Flow is On but its trigger is not registered | Critical / Warning |
| FHRC017 | Trigger registration owned by a disabled user | Critical |
| FHRC018 | Trigger registration owned by an unlicensed or administrative account | High |
| FHRC019 | Duplicate trigger registrations | Warning |
| FHRC020 | Trigger scope is User | Info |
| FHRC021 | Trigger condition that can never be true | High |
| FHRC022 | Flow owner has no licence | Warning |

## Permissions

| Feature | Needs read access to |
|---|---|
| Dashboard | Process, User, Flow Run |
| Audit | Process, Connection Reference, Solution, Solution Component, User |
| Trigger checks | Callback Registration (usually the System Administrator role) |
| Not-triggering check | The tables your flows watch |

Turning flows on or off also needs write access to Process, and changing a connection needs write access to Connection Reference and access to the connection itself.

If something can't be read, the rest still works and the tool says what was skipped. The tool only talks to Dataverse and, if you turn it on, the Power Platform API, both through ToolBox. It sends no data anywhere else.

## Known limitations

- Connection sign-in is only checked when Power Platform API access is on, and only if Microsoft's service returns a status. Its documentation does not promise one. Without it the tool says "not checked", and an expired connection shows up once runs start to fail.
- The list of connections is the one your own account can see, also when ToolBox impersonates another user.
- Run history comes from the Dataverse FlowRun table. That covers solution flows only, keeps 28 days by default, and can be turned off for an environment.
- At most 50,000 runs are read. Beyond that, counts are marked as a lower bound.

## Development

```
npm install
npm run dev        # opens the tool with invented sample data
npm test
npm run build
npm run validate   # the same checks as the marketplace review
```

To try it in ToolBox: build it, turn on the Debug menu in Settings, choose **Load Local Tool** and select this folder. See [docs/TESTING.md](https://github.com/AB27-Dan/pptb-flow-health-repair-center/blob/main/docs/TESTING.md).

## Credits

This is a TypeScript port of the XrmToolBox tool [Flow Health & Repair Center](https://github.com/AB27-Dan/FlowHealthRepairCenter) by Abhishek Bhansali, 365solution (MIT License, Copyright (c) 2026 365solution).

## AI assistance

A substantial part of this code was written with an AI coding assistant. The maintainer is responsible for the code and its behaviour.

## License

MIT. See [LICENSE](https://github.com/AB27-Dan/pptb-flow-health-repair-center/blob/main/LICENSE).
