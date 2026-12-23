# Business Central sandbox acceptance harness

This harness checks whether a Business Central **sandbox** permits application authentication, API metadata discovery and a synthetic customer create/read/update/delete cycle. It uses the documented standard API directly; a passing receipt is **not** evidence that `BusinessCentralConnector` has completed the same live cycle. No live ERP call was made while developing this harness.

## Before a live run

1. Confirm the target environment is a sandbox in the Business Central admin center. The script refuses the literal environment name `production`, but custom names do not prove an environment's type.
2. Register a Microsoft Entra application for service-to-service access. Assign the Business Central **application** permission `API.ReadWrite.All`, grant consent, enable the application on the Business Central **Microsoft Entra Applications** page, and give it the smallest customer permissions needed for this exercise. Microsoft documents both the Entra registration and the separate Business Central grant in its [S2S setup guide](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/administration/automation-apis-using-s2s-authentication). The harness does not use the automation API.
3. Obtain the sandbox tenant, application and company GUIDs plus the application secret through a secure local channel. Put them in process environment variables, not shell history, the repository, the evidence file or a command argument. Ensure the checkout has a commit and note if it is dirty; the receipt records both.
4. Create an output directory under ignored `output/`. Choose a **new** absolute evidence-file path for each run. The harness opens it exclusively; it will not overwrite an earlier receipt.

Required process environment variables: `BC_ACCEPTANCE_TENANT_ID`, `BC_ACCEPTANCE_CLIENT_ID`, `BC_ACCEPTANCE_CLIENT_SECRET`, `BC_ACCEPTANCE_ENVIRONMENT`, `BC_ACCEPTANCE_COMPANY_ID`, and `BC_ACCEPTANCE_ALLOW_WRITES=YES`. The first, second and fifth values must be GUIDs. The environment name must match the confirmed sandbox exactly. The script uses [Microsoft's standard API URL shape](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/webservices/api-endpoint-structure) and does not accept alternate hosts in live mode.

Preview the command without network access:

```powershell
node scripts/bc-sandbox-acceptance.mjs --help
```

After verifying the sandbox and supplying the process environment variables, an authorized operator can explicitly run:

```powershell
node scripts/bc-sandbox-acceptance.mjs --execute --attest-sandbox --confirm-environment=Sandbox --evidence-file=C:\path\to\ignored\output\bc-acceptance-001.json
```

`--attest-sandbox` is the operator's confirmation, not an automatic environment check. Running this command causes real writes. Do not run it against a production tenant or a customer's account without the applicable authorization.

## What the run proves

The script exchanges client credentials for a bearer token, GETs the standard API's [`$metadata`](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/developer/devenv-connect-apps-tips), checks company access, and then [creates](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/api/dynamics_customer_create), reads, [updates](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/api/dynamics_customer_update) and [deletes](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/api/dynamics_customer_delete) a customer named `PRESTON-ACCEPTANCE-<random>`. The updated name keeps that prefix. PATCH and DELETE use the current ETag. A final GET must return 404.

The receipt contains the tested source SHA, dirty flag, synthetic marker, step names, HTTP statuses, timing, result and cleanup state. It excludes credentials, bearer tokens, tenant/company/customer IDs, raw response bodies and server error text. The console summary also includes the synthetic marker, cleanup state and manual-reconciliation flag if the final receipt write fails. `result: pass` requires the full sequence and verified absence. `result: fail` means at least one check failed, even when cleanup later succeeded. `cleanupState: verified_absent` means a final GET observed 404. `manualReconciliationRequired: true` means the script could not prove cleanup. Search the sandbox for the **synthetic marker**, inspect any matching customer manually, and resolve it under normal sandbox procedures. A timed-out POST may have created a record even without a returned ID; the harness will not guess which record to delete.

SIGINT/SIGTERM stops normal steps and gives cleanup a separate bounded attempt. A second forced termination or process crash may interrupt cleanup or leave a partial receipt; treat an incomplete or unreadable receipt as requiring manual reconciliation. If no synthetic marker was retained, search the sandbox for the `PRESTON-ACCEPTANCE-` prefix and inspect records created around the run time. A missing or unverified receipt is not an acceptance result.

Offline regression check (no credentials or ERP access needed):

```powershell
npm run test:bc-sandbox-acceptance
```
