# Testing in a real environment

Automated tests cover the rules and data handling with invented data. These checks need a real, non-production environment. Do them before publishing.

Load the tool: `npm install`, `npm run build`, then in ToolBox turn on the Debug menu in Settings, choose **Load Local Tool** and select this folder.

| # | Step | Expected |
|---|---|---|
| 1 | Open the tool with a connection | Environment name shown; solutions listed; dashboard loads by itself |
| 2 | Compare the last 7 days with Power Automate run history | Run and failure counts match, apart from non-solution flows |
| 3 | Run the audit for all flows, then for one solution | Completes; the flow count matches the environment |
| 4 | Run the XrmToolBox edition on the same environment and scope | Same findings, except FHRC004 and FHRC010 (connection sign-in) |
| 5 | Use an environment with more than 5,000 runs in the period | Every run is counted (this tests paging) |
| 6 | Open the Triggers tab as System Administrator | Registrations listed with owner and state |
| 7 | Repeat the audit as a user who can't read Callback Registration | Audit completes; Triggers says it was not checked |
| 8 | Click **Open in Power Automate** on a flow | The right flow opens |
| 9 | Export each report and open the CSV files in Excel | Columns and special characters are correct |
| 10 | Switch ToolBox between light and dark theme | Everything stays readable |
| 11 | Start an audit and click **Cancel** | It stops; earlier results stay |
| 12 | Switch to another connection | Old results disappear and the new environment loads |
