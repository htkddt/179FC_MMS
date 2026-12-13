# Backend Tests

## Four-role RBAC — WEB-17

The combined WEB-16/WEB-17 regression keeps refresh/logout accessible without an access JWT while the refresh-token service authenticates them. Revoke requires a current principal and preserves repository account ownership/idempotence. `rbac-mongodb.test.ts` exercises refresh, another-account revoke, owner revoke and logout for every role, including Admin without an ownership bypass, and checks one account lookup on revoke. `refresh-http.test.ts` authenticates the revoke DTO checks and separately verifies missing-JWT rejection before persistence. Both refresh and RBAC suites remain in the ordinary integration/database runners.

`integration/rbac-http.test.ts` runs through the actual `AppModule` and global guard with synthetic account lookups. It verifies the complete four-role/default-deny matrix, invalid/conflicting policies, controller inheritance and complete method overrides, role OR plus ownership AND, account/member namespaces, absent/erroring resolvers, role/principal spoofing, stale claims, single account lookup, public endpoints, CORS, safe 401/403/503/500 and `no-store`. It runs both local paths and `/api` paths in the ordinary `npm run test:ci` suite. The existing ValidationPipe probe is explicitly public so it continues to test DTO behavior with the global guard active.

`integration/rbac-mongodb.test.ts` runs in `npm run test:database`. It provisions four synthetic persisted account/member pairs in a disposable `179fc_rbac_manual_<UUID>_local` database, signs in using actual password verification/JWTs, and checks cross-role denial, default-deny before mutation, trusted stored resource ownership, title/role independence, role changes with old tokens, invalid/deleted accounts and dependency outages. Python and `tests/database/requirements.txt` plus manually started loopback MongoDB are required. No fixture controller is added to production. The app, clients and generated database are cleaned up before completion.

Run using Node 26, with `DATABASE_TEST_URI=mongodb://127.0.0.1:27017`, `DATABASE_URI=mongodb://127.0.0.1:27017` and an explicit local `DATABASE_NAME` for the separate readiness fixture. CI's Atlas smoke remains read-only and does not run these local business correctness checks. Record Local and Preview QA plus CI on the same full PR head SHA; local `/api` simulation does not establish Preview PASS.

This directory contains all backend unit, integration, API, and end-to-end test source. Run the commands from `backend/` after `npm ci`:

~~~bash
npm run test:unit
npm run test:integration
npm test
npm run test:ci
~~~

## Runner and Structure

The backend uses Node's built-in test runner with `ts-node/register` in transpile-only runtime mode. Its scripts set `tests/backend/tsconfig.json` as `TS_NODE_PROJECT`, which enables Nest's legacy decorator metadata while keeping test compilation separate from the production `tsconfig.json`; `test:ci` first runs the Nest production build. The integration script uses `cross-env` to expose `backend/node_modules` to this centralized test directory on Windows and CI. `supertest` drives the Nest HTTP server through a temporary OS-assigned loopback listener, releases it when each request settles, and never uses the fixed production port `3000`.

~~~text
tests/backend/
├── integration/
│   ├── backend-readiness.test.ts # Real MongoDB readiness; separate test:database runner
│   ├── http-bootstrap.test.ts   # Health endpoint and ValidationPipe HTTP behavior
│   ├── startup-failure.test.ts  # Failed bootstrap cleanup and credential redaction
│   └── vercel-bootstrap.test.ts # Exported handler and public API prefix
├── tsconfig.json                # Test-only TypeScript decorator settings
├── unit/
│   └── app.service.test.ts     # Service-only health response
└── README.md
~~~

`unit/` is for deterministic logic that does not construct a Nest application. `integration/` is for application-module and HTTP contract checks. The initial integration suite covers `GET /health`, its exact response shape, an accepted synthetic payload, and a rejected payload with an invalid value and a non-whitelisted property.

`unit/database-startup.test.ts` covers nested TLS/DNS/authentication/authorization/network/timeout classification, unknown/cyclic failures, failed-client cleanup and credential redaction. The driver is mocked; it makes no connection. `integration/startup-failure.test.ts` runs the actual bootstrap in a foreground child against an ephemeral loopback peer which closes sockets before authentication. It requires exit 1 before the timeout, a safe category, no credential/URI in captured output, and no successful listener startup. The child and peer are cleaned up within the test. These checks run through the ordinary unit/integration commands and do not replace the live MongoDB readiness smoke test.

`integration/vercel-bootstrap.test.ts` sets `VERCEL=1` and awaits the actual bootstrap with the database disabled. It requires an initialized Express handler and no application listener, then drives real health/readiness requests through that handler. The separate Linux packaging test repeats the exported-handler contract against the bundled Vercel artifact and forbids application listening while importing it.

## Lifecycle and Data Policy

The integration suite constructs a Nest application with `@nestjs/testing`, applies the same `configureHttpApplication` function as `backend/src/main.ts`, and calls `app.init()`. The test does not call production `app.listen`; Supertest temporarily binds an OS-assigned loopback listener for each HTTP request and releases it when that request settles. The `after` hook calls `app.close()` to close the Nest application and remaining Nest handles. The suite timeout is ten seconds, it never uses port `3000`, and it requires no external service.

Use English file names and test descriptions. Keep fixtures, test-only modules, and test configuration under `tests/backend/`; use synthetic data only. Do not add tests, fixtures, credentials, or member data under `backend/src` or any production directory.

## Coverage and Artifacts

There is no coverage threshold or coverage report yet: a baseline has not been established. Node test output is emitted to standard output; no test artifact is written inside the repository. A failing test makes its `node --test` command, and therefore `npm test` and `npm run test:ci`, exit non-zero.

## MongoDB test boundary

`unit/access-token.test.ts` checks JWT configuration, required claims, signature/algorithm/issuer/audience attacks, expiration, scrypt verification, independent salts and exact password bytes. `integration/auth-http.test.ts` tests production HTTP validation (including malformed JSON and oversized bodies), normalized aliases, minimal JWT/account responses, fresh account role lookup, uniform credential failures, missing/deleted accounts, fake/expired tokens, safe outages and unexpected exceptions, no-store headers and log privacy. These isolated suites override the account repository with synthetic records and provide their own synthetic signing key.

`integration/auth-mongodb.test.ts` also runs through `npm run test:database`. It requires Python dependencies in `tests/database/requirements.txt` and credential-free loopback `DATABASE_TEST_URI` (default `mongodb://127.0.0.1:27017`). It initializes schema/indexes in `179fc_auth_test_<UUID>_local`, inserts a synthetic account with a freshly generated hash, exercises HTTP sign-in/current-account against the real driver, verifies unique aliases/validators and account deletion, drops only that generated database, and closes its own driver to verify safe outage responses. It never reads or mutates the application's database records and does not stop the manually managed MongoDB service. The fixture contains no reusable default login.

`integration/auth-manual-account.test.ts` runs in the same local runner. It invokes the manual Python provisioner's function with a generated synthetic password held only in memory, then drives real HTTP sign-in by both aliases and checks the exact public account fields and password-whitespace rejection. It closes the app and drops only its generated `179fc_jwt_manual_<UUID>_local` database. The interactive user's account is never created by the test. `test:unit` includes all unit files (both auth and Atlas guards), while `test:integration` explicitly includes auth HTTP and Atlas driver regression checks without invoking either live database runner.

The existing `test:unit` and `test:integration` scripts set `DATABASE_ENABLED=false`, retaining their isolated lifecycle. `integration/backend-readiness.test.ts` awaits the real Nest bootstrap, connects to disposable loopback MongoDB, checks HTTP `200` / `database: ready`, then closes app/driver handles. Run it separately for QA with `npm run test:database` from `backend/`; the ordinary integration command names isolated files explicitly and excludes this MongoDB-dependent case. CI uses the separate Atlas runner below.

Python seed, initializer and schema tests/fixtures/configuration remain in `tests/database/` for QA with disposable local targets and synthetic records. See [database coverage and local reproduction](../database/README.md). Do not treat isolated backend `npm test` or Atlas connectivity as business data/schema correctness evidence.

## Atlas CI smoke

WEB-16 adds `unit/refresh-config.test.ts` and isolated `integration/refresh-http.test.ts` to the normal runner. They cover refresh TTL bounds, validation before persistence, malformed/oversized JSON, safe errors, disabled DB and no-store responses. The existing JWT HTTP fixture stubs only session creation and expects the additive sign-in fields.

`integration/refresh-mongodb.test.ts` runs in `npm run test:database` with the same credential-free loopback guard. It initializes only `179fc_refresh_<UUID>_local`, inserts synthetic accounts, uses the real session repository and checks hash-only strict schema, TTL index, fixed expiry/rotation cap, persistence across app/driver reloads, replay revocation, forged-token safety, independent families, idempotent logout, revoke ownership, role updates/deleted accounts and sanitized outages/logs. An injected one-shot account-read failure requires `503` with an unchanged session document, followed by successful refresh with the same token after recovery. A paused account lookup lets logout/revoke complete before CAS and requires refresh rejection without rotation. Five concurrent refreshes run across five families; each has one winner, four reuse refusals and a revoked winner. Cleanup closes apps and drops only that generated database. Pre-merge QA uses Local and candidate Preview per Kiet's WEB-16 clarification, with deployment SHA and approved test accounts. Production verification follows an authorized release; local MongoDB results do not establish deployed lifecycle or Atlas CI PASS.

Kiet Huynh must provision `ATLAS_CI_URI` and `ATLAS_CI_HOST` in the GitHub Actions secret manager. Use a separate Atlas CI user with the `read` role limited to `179fc_mms_preview`; never reuse a runtime `readWrite`, initializer or production identity. The owner must independently confirm the hostname and preview database mapping and retain role evidence outside logs. A successful ping does not prove least privilege. Runner egress must be approved in Atlas; prefer approved fixed egress. Vercel Preview connectivity is not evidence that Actions has access. This change does not provision credentials, modify network allowlists or change deployment settings.

`runs.yml` forwards only those two named secrets to `backend-ci.yml`; only the Database smoke step receives them. The URI maps to `DATABASE_URI`; the workflow fixes `DATABASE_NAME=179fc_mms_preview`, `DATABASE_ENABLED=true` and `DATABASE_CONNECT_TIMEOUT_MS=10000`. Secrets are optional at the workflow-call boundary so missing secrets fail Database explicitly without preventing Build/Test. Fork PRs or other contexts without secrets fail Database and cannot claim PASS. Never switch to `pull_request_target` or `secrets: inherit` to bypass this boundary.

From `backend/`, `npm run test:atlas` runs `integration/atlas-readiness.test.ts`. The guard requires `mongodb+srv://`, a credential-bearing URI whose host exactly matches the independently confirmed `ATLAS_CI_HOST` (Atlas `*.mongodb.net`), and an absent or exact preview database path. It rejects unknown or duplicate URI options and TLS verification bypasses. Supported options are `authSource=admin` or the preview name, `tls=true`/`ssl=true`, boolean `retryReads`/`retryWrites`, `w=majority` and an alphanumeric/underscore/hyphen `appName` of at most 64 characters. Unsupported options must be reviewed before changing the guard.

The runner validates before importing application startup, then captures the child runtime stdout/stderr in memory (maximum 1 MiB, no raw logs or topology emitted). The child validates again, starts the actual Nest bootstrap with `PORT=0` and `VERCEL=0`, and only connects/pings MongoDB. `GET /health/ready` must return HTTP 200 and exactly `{service: "179fc-mms-backend", status: "ok", database: "ready"}`. HTTP has a 15-second timeout; the child has a 30-second timeout and is forcibly stopped on timeout. App/driver cleanup must complete before the success marker. The parent requires exit 0, that marker, and no error/fatal anywhere in captured runtime output. Failures expose only fixed categories. No seed, migration, collection/index changes or member queries occur.

`unit/atlas-smoke.test.ts` covers missing/unsafe targets, TLS options, log errors/fatal, timeout/process failures and absent readiness evidence. `fixtures/atlas-environment.ts` generates synthetic URI username/password values in memory with `randomUUID()` and URL setters; source stores no credential-bearing Atlas URI literals. Redaction assertions check the generated URI and credentials. `integration/atlas-smoke-regression.test.ts` preloads a fake driver for the real bootstrap/HTTP/cleanup success, startup authentication failure, readiness 503 and error-log paths. Its fixture accepts only `ping`, never connects externally and is never loaded by `test:atlas`. These checks run in ordinary `npm test`; they do not count as a live Atlas smoke. Real Atlas credentials enter only through Actions secrets. Historical Secret scanning alerts can still reference earlier commits after the fixture fix; keep Git history and scanning settings intact.

Tester records the full PR head SHA, CI run/job URL, Database conclusion and sanitized smoke summary. Database CI PASS requires the job actually ran and completed successfully, verified HTTP/readiness, and clean captured runtime logs. Missing secrets, wrong target, DNS/TLS/auth/network/timeout/startup/readiness/log errors, skipped/cancelled/absent/pending jobs are not PASS. QA local schema/seed/data results are a separate required entry; Atlas CI PASS never proves business data/schema correctness. Never attach a URI, secret, host/topology dump or real member data to evidence.
