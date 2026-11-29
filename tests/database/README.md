# Database Tests

Python `unittest` covers the synthetic account/member/team graph separately from the backend Node suites. Run commands from the repository root with Python 3.10+:

```powershell
python -m pip install pymongo quickjs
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

Cross-collection references are checked by the seed before writing. MongoDB JSON Schema alone does not enforce foreign keys; arbitrary direct writes must use their own relationship validation. No API/authentication behavior is covered.

## CI and artifacts

Database tests are manual local QA commands. They are not included in `backend`'s `npm test`, deployment tests or GitHub workflows. Backend tests retain `DATABASE_ENABLED=false`; CI does not install/start MongoDB or run `tests/database/`. Frontend mocks remain active. No cloud database is configured.

Results go to stdout/stderr. No fixture containing real member information, URI, `.env`, runtime dump or database artifact should be committed. Temporary UUID databases are the only disposable resources created by this suite.
