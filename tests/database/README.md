# Database Tests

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

## CI and artifacts

Backend CI now has a **Database** job after Build. A fresh `mongo:8.0` service has a ping health check and is destroyed with the runner. Python 3.12 installs `tests/database/requirements.txt` and runs `python -m unittest discover -s tests/database -p 'test_*.py' -v` with `RUN_DATABASE_TESTS=true`. Offline deploy guards mock cloud clients; live checks use UUID loopback databases.

The job also uses Node 26 and `npm run test:database` in `backend/`, with database enabled, an explicit loopback URI and `179fc_mms_ci_local`. Its source is [backend integration readiness](../backend/integration/backend-readiness.test.ts), separate from the Python suites here. The smoke test awaits the actual `src/main.ts` startup Promise, requires HTTP `200` / `database: ready` on an OS-assigned port, and closes app/driver handles. Connectivity does not need seeded records. Existing schema/ownership regression checks stay enabled. Any nonzero command/service failure fails CI; there is no cloud-secret or `continue-on-error` dependency. Tester can inspect the exact-SHA CI logs/check result; skipped/absent/failed checks are not PASS.

For local reproduction, start disposable MongoDB, export `DATABASE_URI`, `DATABASE_NAME=179fc_mms_ci_local`, `DATABASE_ENABLED=true`, `DATABASE_CONNECT_TIMEOUT_MS=10000`, then run the Python command above and backend `npm run test:database`. Ordinary backend `npm test` and artifact checks keep their database-disabled isolation. CI verifies wiring independently of live Atlas/Vercel readiness.

Results go to stdout/stderr. No fixture containing real member information, URI, `.env`, runtime dump or database artifact should be committed. Temporary UUID databases are the only disposable resources created by this suite.
