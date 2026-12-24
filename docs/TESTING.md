# Testing in a real environment

Automated tests cover the rules and data handling with invented data. These checks need a real, non-production environment. Do them before publishing.

Load the tool: `npm install`, `npm run build`, then in ToolBox turn on the Debug menu in Settings, choose **Load Local Tool** and select this folder.

| # | Step | Expected |
|---|---|---|
| 1 | Open the tool with a connection | Environment name shown; solutions listed; dashboard loads by itself |
| 2 | Compare the last 7 days with Power Automate run history | Run and failure counts match, apart from non-solution flows |
| 3 | Run the audit for all flows, then for one solution | Completes; the flow count matches the environment |
| 4 | Run the XrmToolBox edition on the same environment and scope | Same findings; FHRC004 and FHRC010 only when both check connection sign-in |
| 5 | Use an environment with more than 5,000 runs in the period | Every run is counted (this tests paging) |
| 6 | Open the Triggers tab as System Administrator | Registrations listed with owner and state |
| 7 | Repeat the audit as a user who can't read Callback Registration | Audit completes; Triggers says it was not checked |
| 8 | Click **Open in Power Automate** on a flow | The right flow opens |
| 9 | Export each report and open the CSV files in Excel | Columns and special characters are correct |
| 10 | Switch ToolBox between light and dark theme | Everything stays readable |
| 11 | Start an audit and click **Cancel** | It stops; earlier results stay |
| 12 | Switch to another connection | Old results disappear and the new environment loads |

## Changes

Use flows made for testing, in a non-production environment.

| # | Step | Expected |
|---|---|---|
| 13 | Before turning on repair mode, open every tab | No way to change anything |
| 14 | Turn on repair mode, tick a test flow and choose **Turn off ticked** | A plan appears; nothing is ticked; the flow is still on in Power Automate |
| 15 | Approve it and confirm the environment | Result says Succeeded; Power Automate shows the flow off |
| 16 | Choose **Plan a rollback** and approve it | The flow is on again |
| 17 | Turn on a parent and its child flow together | The child is first in the plan; both end up on |
| 18 | Plan a change, then change the same flow in Power Automate before approving | The change is skipped and nothing is written |
| 19 | Plan turning on a flow with a Dataverse trigger as an unlicensed or administrative user | A warning names the account that will own the trigger |
| 20 | Repeat 14 as a user without write access to the flow | Blocked: no write access |
| 21 | Change the connection of a test reference | Needs the "sign-in was not checked" option; Power Automate shows the new connection |
| 22 | Try to turn on a flow whose connection is broken | Failed, with the message from Power Automate |
| 23 | Turn off 10 test flows and click **Cancel** halfway | The current one finishes; the rest are skipped |

## Connection sign-in and compare

| # | Step | Expected |
|---|---|---|
| 24 | Run the audit without Power Platform API access | Connections says sign-in was not checked, and why |
| 25 | Turn on Power Platform API access and run the audit again | Connections says how many were checked. **Write down whether any status came back:** Microsoft does not document it |
| 26 | If statuses came back, sign out of a test connection and run the audit | FHRC004 for the flows that use it |
| 27 | Use an audit as the baseline, connect to another environment and run the audit there | Known differences appear; connection IDs are not listed |
| 28 | Export a snapshot, restart ToolBox and choose the file as the baseline | Same result as 27 |
| 29 | Choose another JSON file as the baseline | Clear message; nothing changes |

## Trigger repair

Use a test flow with a Dataverse trigger.

| # | Step | Expected |
|---|---|---|
| 30 | Choose **Repair trigger** as an unlicensed or administrative account | Blocked: the new trigger would have the same problem |
| 31 | Repair the trigger as an active, licensed account | Succeeded; the Triggers tab shows one registration, owned by that account |
| 32 | Create a row that should start the flow | The flow runs once |
| 33 | Repair a flow whose old registration owner is enabled but unlicensed | The old registration is gone |
