# Database Scripts

## Implemented importer

`import-frontend-mocks.py` imports every current synthetic dataset exported from `frontend/src/mocks/` into the local MongoDB database configured by `backend/.env`. It uses Python's `pymongo` driver for the local database and `quickjs` to read the existing frontend JavaScript mock modules without adding a JavaScript automation script.

Install the importer dependencies before using either mode:

~~~powershell
python -m pip install pymongo quickjs
~~~

Run it from `backend/` only after Kiet Huynh has started and verified the local MongoDB service manually:

~~~powershell
npm run database:import-mocks
~~~

To validate source mapping and document IDs without reading `.env` or connecting to MongoDB, run this command from the repository root:

~~~powershell
python scripts/database/import-frontend-mocks.py --dry-run
~~~

The importer reads `backend/.env` without printing its URI, connects with a five-second timeout, pings the target, imports the documents below, and closes its MongoDB client before exiting.

| Source export | Local collection |
| --- | --- |
| `members.js:members` | `members` |
| `dashboard.js:dashboardStats` | `dashboard_stats` |
| `dashboard.js:teamPosts` | `dashboard_posts` |
| `dashboard.js:upcomingEvents` | `events` |
| `help.js:guides` | `help_guides` |
| `help.js:articleDetails` | `help_article_details` |
| `help.js:articles` | `help_search_entries` |
| `posts.js:posts` | `posts` |
| `posts.js:PostStatus` | `post_statuses` |
| `settings.js:initialSettings` | `settings` |

Each imported document has a stable `mockId` plus `_mockImport.source`. For collections other than `members`, rerunning replaces its own records and removes only stale records previously imported from the same export. Members use the shared domain seed described below, which retains stale records to preserve references. Unrelated local documents are never replaced or deleted.

## Account/member/team schema and seed

WEB-17 expands the stored account-role enum to `club_admin`, `coach`, `media`, `member`; the ordinary member seed keeps its previous explicit Admin/Member assignments. Deploying new code does not migrate an existing validator. `update-rbac-schema.py` validates existing accounts, then updates only the `accounts` validator without changing documents or indexes. It accepts loopback `_local` targets or an explicitly confirmed Atlas `_preview` target, refuses Production, and uses process environment variables without implicitly reading `.env`. See [exact invocation and Preview boundary](../../backend/README.md#existing-database-validator-and-synthetic-qa).

`provision-rbac-local.py` prepares four persistent synthetic accounts only in `179fc_rbac_manual[_tag]_local`, with hidden user-chosen passwords and normalized `rbac-<role>@example.invalid` aliases. It refuses unrelated records before DDL or writes and keeps account IDs separate from member IDs and titles. Reruns accept only refresh families linked to the four fixture accounts, rotate supplied credentials and revoke those accounts' active refresh families while preserving their records. Unrelated sessions are refused before writes. The automatic tests use UUID versions of this database and clean them up; manual provisioning leaves its database available until deliberate cleanup. No default passwords or Preview writes are included.

From the repository root, validate the graph without `.env` or a database, then seed only after reviewing the local target:

```powershell
python scripts/database/seed-local.py --dry-run
python scripts/database/seed-local.py
```

From `backend/`, `npm run database:seed` invokes the same Python entrypoint. Both write commands require `DATABASE_ENABLED=true` and load `backend/.env` only for environment keys not already set. Dependencies are `pymongo` and `quickjs`; Python 3.10+ is required. Five-second connect/server-selection/socket timeouts and context-managed clients bound network waits and close connections.

| Collection | Stable ID and mapping | Validation/indexes |
| --- | --- | --- |
| `teams` | Explicit IDs below; all eight teams are seeded, including empty teams | Required nonempty string `id`, `name`; unique `id` |
| `members` | Preserve `members.js` `id` and `mockId`; add `teamId`, retain `team` display label and all existing synthetic profile fields | Required nonempty string `id`, `name`, `role`, `team`, `teamId`; unique `id`, lookup index on `teamId` |
| `accounts` | `account-<member.id>`; `memberId` references member `id` | Required nonempty string `id`, `memberId`, `role`; role enum `club_admin` / `coach` / `media` / `member`; unique `id` and unique `memberId` |

| Team label | Stable ID |
| --- | --- |
| First Team | `first-team` |
| Management | `management` |
| Media | `media` |
| Women’s Team | `womens-team` |
| Academy | `academy` |
| Partnerships | `partnerships` |
| Community | `community` |
| Medical | `medical` |

The current fixture produces 8 teams, 30 members and 30 accounts. Synthetic `tuan-kiet` gets account role `club_admin`; all other accounts get `member`. This assignment is explicit, independent of the free-text `members.role` job title. Seeded accounts have no password or default credential and cannot sign in until explicitly provisioned.

179FC-15 adds optional account `loginIdentifiers` (1–2 unique lowercase canonical ASCII aliases) and `passwordHash` (bounded scrypt format). A unique partial multikey `account_login_identifier_unique` index prevents email/username collisions across accounts while allowing legacy records with no aliases. Validators enforce canonical alias and hash format; no provisioning runs during seed/startup. Reseeding updates owned account graph fields while preserving provisioned credentials. See [JWT contract and provisioning boundary](../../backend/README.md#jwt-sign-in-and-current-account-179fc-15). Existing conflicting aliases/credential fields require manual review before applying schema/indexes; this initializer does not normalize or rewrite them.

`database_seed.py` is the shared implementation. It validates the entire graph (required fields, duplicate stable IDs, role enum, one account per member, member/team and account/member references) before connecting or writing. MongoDB strict/error JSON Schema validators enforce shapes and role enum on subsequent inserts/updates; foreign-key enforcement across collections remains the writer's responsibility. Unique stable-ID indexes are partial on string IDs, preserving unrelated legacy records without IDs. Existing invalid unrelated records are not rewritten or removed; after validators are installed, any future update of such a record must meet the schema. Pre-existing duplicate string IDs or conflicting indexes fail the operation for manual review.

WEB-16 also installs an empty `refresh_sessions` collection with strict hash/state/date schema, the built-in unique `_id`, `refresh_session_account` on `accountId` and `refresh_session_expiry` on `expiresAt` (`expireAfterSeconds=0`). No refresh token or session is seeded; existing sessions are preserved. The initializer still refuses any nonempty target. Production/nonempty cloud migration is a separate owner-authorized operation, and startup never creates these indexes. See [refresh lifecycle and rollout](../../backend/README.md#refresh-token-lifecycle-web-16). The manual synthetic provisioner permits only sessions belonging to its fixed synthetic account, rejects unrelated sessions before changes, and revokes that account's refresh families on explicit password reprovisioning. Its previously issued access JWTs expire normally.

Accounts/teams use `_localSeed.source=179fc-local-domain-v1`; members retain `_mockImport.source=frontend/src/mocks/members.js:members`. Both commands delegate domain writes to this same seed, so an existing imported member is enriched with `teamId` in place, preserving its MongoDB `_id`. The importer also seeds teams/accounts; its remaining nine collection mappings are unchanged. Neither command prunes domain collections: stale records may still be referenced. A changed fixture upserts owned records by stable ID without deleting old records. An ID or account/member link owned by another source causes a failure before schema/data writes. Run one writer at a time: local standalone MongoDB provides no multi-collection transaction here. A database/index failure can leave partial schema or owned upserts; resolve the reported conflict and rerun. No automatic rollback or destructive cleanup is performed.

Run the offline and live suites documented in [`tests/database/README.md`](../../tests/database/README.md) for QA with disposable loopback MongoDB. Database CI separately checks read-only Atlas connectivity/readiness using `test:atlas`; it never seeds, writes, or runs local correctness suites. Ordinary Node unit/artifact tests remain database-disabled.

## Manual synthetic JWT login

After the PR is conflict-free and Tester records QA/CI PASS on its current head, run from the repository root in an interactive terminal:

```powershell
python scripts/database/provision-jwt-local.py
```

The command prompts for a private password twice without echo and creates `jwt-manual@example.invalid` (username alias `jwt-manual`, account ID `account-jwt-manual-member`, role `member`) in the dedicated loopback database `179fc_jwt_manual_local`. It creates a synthetic member and team graph with the existing schema/indexes. It never reads `.env`, assigns a default password, writes a credential file, or prints the password/hash. Rerunning explicitly rotates the password while preserving stable IDs. The Python scrypt parameters/format match backend verification.

`--uri` accepts only the existing guarded credential-free loopback URI contract. `--database-name` is limited to `179fc_jwt_manual_local` or `179fc_jwt_manual_<tag>_local`; arbitrary application, Atlas and production databases are refused. Any unrelated collection, ID or ownership marker stops the operation before DDL or writes. Noninteractive execution is refused before prompting, avoiding getpass fallback echo. An interrupted multi-collection write can leave partial synthetic data; rerun against the same isolated target after resolving the failure. The command performs no pruning or automatic deletion.

Configure the local backend to use that exact database and a private signing key, then follow [the manual JWT request walkthrough](../../backend/README.md#manual-synthetic-local-account). This command does not provision a Preview account. Preview use requires an independently authorized write, deployment/SHA verification, and credential delivery through an approved private channel.

## Atlas deploy mode

The same `seed-local.py` entrypoint supports `--target local` (default) and `--target deploy`. Nothing seeds automatically during startup/deployment. `npm run database:seed-local` keeps local synthetic behavior; `npm run database:seed-deploy` selects the cloud path.

Deploy defaults to **schema/indexes only, zero documents**: `teams`, `members`, `accounts` use 179FC-14's validators/indexes. Empty initialization is idempotent and materializes the database without fake members. Any document in any existing collection stops initialization before schema changes. It never drops collections/databases/documents. Run one initializer/writer at a time; rerun interrupted DDL only after resolving the reported failure.

Deploy requires `DATABASE_ENABLED=true`, a credentialed Atlas `mongodb+srv://` URI, `DATABASE_NAME` and independent exact confirmations `DATABASE_DEPLOY_HOST` / `DATABASE_DEPLOY_NAME`. Mismatched host/name/path, `_local` names and insecure TLS settings are refused before constructing a client. Atlas topology discovery stays enabled; the local guard retains `directConnection=True`.

Use an explicit private `--env-file backend/.env.preview` or `backend/.env.production` made from its example, or inject variables. Existing process values take precedence. Deploy never silently reads the local `backend/.env`. Deploy `--dry-run` validates target and planned counts without network access; local `--dry-run` preserves fully offline validation without reading `.env`.

```powershell
python scripts/database/seed-local.py --target deploy --env-file backend/.env.preview --dry-run
python scripts/database/seed-local.py --target deploy --env-file backend/.env.preview
```

Use a separate approved one-time administrative credential for DDL; runtime users need only database-scoped `readWrite`. Keep initializer credentials out of Vercel runtime. Synthetic preview seed requires `--include-synthetic`, a `_preview` name and matching independent confirmations; production synthetic seed is refused. Ownership preflight/idempotent upserts remain unchanged. The ten-export mock importer stays local-only because its non-domain pruning is unsuitable for cloud deployment.

## Safety and recovery

- Local seed and mock importer refuse a URI other than `mongodb://` on a single loopback host, without options/fragments or a different database path. They force `directConnection=True` to prevent topology discovery from contacting other hosts.
- Local names must be at most 63 letters/digits/underscore/hyphen and end in `_local`. The separate deploy guard above applies only with explicit `--target deploy`.
- It imports the repository's synthetic frontend mock data only. It must never be pointed at real member data.
- Stop MongoDB with the service manager or console process selected during manual installation; this repository does not manage its lifecycle.
- To discard trial data, first confirm the local `DATABASE_NAME`, then use the MongoDB shell or administration tool to run `db.dropDatabase()` against that database. This is destructive; start MongoDB manually again before rerunning the importer.

This script is an import foundation, not a frontend-backend integration. The frontend continues to use its existing mock/localStorage adapters until a later feature connects it to APIs.
