# Database Tests

## RBAC schema and provisioning — WEB-17

After WEB-16 integration, the RBAC provisioner must rerun with an empty or fixture-owned `refresh_sessions` collection, revoke active fixture families on password rotation without deleting them, preserve the TTL/account indexes, and refuse unrelated sessions before schema/credential writes. Two live cases in `test_rbac.py` verify these boundaries in disposable UUID databases.

`test_rbac.py` covers the four-role schema, legacy seed assignment independent of job titles, unsafe target/password rejection before connecting, production/unconfirmed Preview migration refusal, and opt-in MongoDB provisioning/migration checks. Live cases verify existing-validator expansion without document changes, all four permitted roles, unknown-role rejection, refusal of invalid legacy records before DDL, rerun identity stability and unrelated-data preservation.

With MongoDB running on loopback, run from the repository root:

```powershell
$env:RUN_DATABASE_TESTS = 'true'
$env:DATABASE_TEST_URI = 'mongodb://127.0.0.1:27017'
python -m unittest discover -s tests/database -v
```

Build the backend first for the existing Python/Node password interoperability check. All live RBAC resources use UUID `_local` databases and are removed by cleanup hooks. Without the opt-in flag, live cases skip and do not count as QA database PASS. [Backend RBAC operations](../../backend/README.md#existing-database-validator-and-synthetic-qa) document the schema-only migration, persistent local four-role fixture and separately authorized Preview preparation. No Preview or Production write is performed by these tests.

Python `unittest` covers the synthetic account/member/team graph separately from the backend Node suites. Run commands from the repository root with Python 3.10+:

```powershell
python -m pip install -r tests/database/requirements.txt
python -m unittest discover -s tests/database -p test_seed_unit.py -v
```

The offline suite checks stable mapping, all eight teams, account roles independent of member job titles, duplicate IDs, account/member and member/team orphans, source ownership, malformed fields and unsafe target rejection before any client is constructed. It reads repository synthetic mocks; it does not read `.env` or connect to MongoDB.

## Opt-in MongoDB suite

Start MongoDB manually on loopback first. Do not use real member data. Run:

```powershell
$env:RUN_DATABASE_TESTS = "true"
$env:DATABASE_TEST_URI = "mongodb://127.0.0.1:27017"
python -m unittest discover -s tests/database -p test_seed_mongodb.py -v
Remove-Item Env:RUN_DATABASE_TESTS
Remove-Item Env:DATABASE_TEST_URI
```

This suite is skipped unless `RUN_DATABASE_TESTS=true`. A skipped suite is not database PASS evidence. An unavailable MongoDB fails the opted-in suite. `DATABASE_TEST_URI` defaults to the loopback URI above and uses the same guard as the seed: one loopback host, no URI options. The tests never use the application's `DATABASE_NAME` or `.env` target. Each case generates `179fc_seed_test_<UUID>_local`, drops only that exact database in cleanup, and closes its client even on failures. The CLI regression runs with explicit environment overrides and a 30-second subprocess timeout; database operations use five-second connection, selection and socket timeouts. Tests do not stop the manually managed MongoDB service.

Live checks cover two CLI seed runs, repeatable `_id` values and counts, preservation of unrelated and stale records, enrichment of legacy imported members, ownership/ID/link collisions before writes, MongoDB shape/role validators and unique indexes, invalid graphs without database effects, and seed/importer interoperability in both orders.

Credential regressions verify that legacy accounts remain without credentials, reseeding preserves explicitly provisioned hashes/aliases, and MongoDB rejects duplicate, mixed-case, empty or repeated aliases. Cross-collection references are checked by the seed before writing. MongoDB JSON Schema alone does not enforce foreign keys; arbitrary direct writes must use their own relationship validation. HTTP/JWT behavior is covered separately by `tests/backend/integration/auth-mongodb.test.ts` through backend `npm run test:database`.

WEB-16's initializer adds an empty `refresh_sessions` collection with strict hash/state schema and expiry/account indexes; domain seed result counts still describe only teams, members and accounts. Manual provisioner regressions cover reprovisioning with an existing owned session, refresh revocation on explicit password rotation and refusing unrelated sessions before credential changes. Real refresh HTTP/race/persistence tests live in `tests/backend/integration/refresh-mongodb.test.ts` and run through the backend database command.

## QA local correctness and CI boundary

`test_provision_jwt_local.py` adds offline guards for unsafe targets/passwords and opt-in UUID MongoDB cases for a manual synthetic member/login, explicit password rotation, and preservation of unrelated records. The interoperability case runs Node against `backend/dist/auth/password.js` to verify the Python-generated hash, including password whitespace/Unicode. Install backend dependencies and run `npm run build` in `backend/` before the complete opt-in Python suite, using Node 26. The test drops only its own `179fc_jwt_manual_<UUID>_local` database and leaves no persistent manual credential.

Tester runs these correctness suites during QA against manually started loopback MongoDB. With `RUN_DATABASE_TESTS=true` and `DATABASE_TEST_URI=mongodb://127.0.0.1:27017`, run `python -m unittest discover -s tests/database -p 'test_*.py' -v` from the repository root after installing requirements. Offline deploy guards mock cloud clients; live checks use UUID loopback databases. Record full candidate SHA, command, exit code, test totals/skips and schema/seed/data results. Skipped live cases or an unavailable MongoDB are not QA database PASS.

Backend CI's **Database** job now runs only `npm run test:atlas` against the fixed Atlas non-production database, using dedicated read-only CI secrets. It connects/pings and verifies real HTTP readiness without writes, member queries, seed, migration or business schema checks. The Python suites here and local `npm run test:database` are retained for QA and are not CI pass conditions. See [Atlas setup and evidence rules](../backend/README.md#atlas-ci-smoke). Tester reports Database CI PASS only for an actually successful exact-head job with verified readiness and clean runtime logs; missing secrets, errors, skipped/cancelled/absent/pending jobs are not PASS. CI connectivity PASS does not prove schema/seed/data correctness.

For the separate QA HTTP readiness check, export `DATABASE_URI=mongodb://127.0.0.1:27017`, `DATABASE_NAME=179fc_mms_qa_local`, `DATABASE_ENABLED=true`, `DATABASE_CONNECT_TIMEOUT_MS=10000`, then run `npm run test:database` from `backend/`. Source is [backend integration readiness](../backend/integration/backend-readiness.test.ts); it uses an OS-assigned port and closes app/driver handles. Connectivity does not need seeded records. Ordinary backend `npm test` and artifact checks retain their database-disabled isolation and require no Atlas credential.

Results go to stdout/stderr. No fixture containing real member information, URI, `.env`, runtime dump or database artifact should be committed. Temporary UUID databases are the only disposable resources created by this suite.
