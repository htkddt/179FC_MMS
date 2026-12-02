# Backend Tests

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

The existing `test:unit` and `test:integration` scripts set `DATABASE_ENABLED=false`, retaining their isolated lifecycle. `integration/backend-readiness.test.ts` belongs to backend integration because it awaits the real Nest bootstrap, connects to disposable MongoDB, checks HTTP `200` / `database: ready`, then closes app/driver handles. Run it separately with `npm run test:database` from `backend/`; the ordinary integration command names its isolated files explicitly and does not include this MongoDB-dependent case. The Database CI job provides MongoDB and calls this same runner after the Python suites.

Python seed, initializer and schema tests/fixtures/configuration remain in `tests/database/`; backend HTTP readiness stays here. Both use disposable targets, synthetic records, explicit timeouts and closed handles. See [database coverage and local reproduction](../database/README.md). Do not treat isolated backend `npm test` as MongoDB coverage.
