# Flow Health & Repair Center

A [Power Platform ToolBox](https://www.powerplatformtoolbox.com/) tool that explains why Power Automate cloud flows fail, stop, or never start.

**This version is read-only.** It never changes anything in your environment. Repair, bulk on/off and environment compare are planned.

By **Abhishek Bhansali**, [365solution](https://www.365solution.dk/).

## What it does

| Tab | What you see |
|---|---|
| Dashboard | One line that says how many flows need attention, then one row per flow: what is wrong and what to do. Finds flows suspended by a data policy (DLP), turned off after failures, failing now, or On but not triggering. |
| Findings | Results of the audit rules below, each with evidence and a recommended action. |
| Flows | Every flow with its owner, solutions, connectors, trigger, filters and findings. |
| Triggers | The hidden Dataverse registration behind each "When a row is added, modified or deleted" trigger, and whether its owner is disabled or unlicensed. |

Export findings and flow inventory as CSV, or the whole audit as JSON. Exports never contain flow definitions, tokens or callback URLs.

## Get started

1. Connect to a Dataverse environment in Power Platform ToolBox and open the tool. The dashboard loads by itself.
2. Click **Run audit** to add connection reference and trigger checks.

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
| FHRC005 | Flow is suspended / off | Warning / Info |
| FHRC006 | Flow owner is a disabled user | Warning |
| FHRC008 | Connection reference not used by any cloud flow (all-flows scope only) | Info |
| FHRC009 | Flow definition missing or unreadable | Warning |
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

If something can't be read, the rest still works and the tool says what was skipped. The tool only talks to Dataverse, through ToolBox. It sends no data anywhere else.

## Known limitations

- It does not check whether each connection still signs in. An expired connection shows up once runs start to fail.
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
