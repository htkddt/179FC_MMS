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
| `accounts` | `account-<member.id>`; `memberId` references member `id` | Required nonempty string `id`, `memberId`, `role`; role enum `club_admin` / `member`; unique `id` and unique `memberId` |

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

The current fixture produces 8 teams, 30 members and 30 accounts. Synthetic `tuan-kiet` gets account role `club_admin`; all other accounts get `member`. This assignment is explicit, independent of the free-text `members.role` job title. Accounts contain no password, credential, token or authentication implementation.

`database_seed.py` is the shared implementation. It validates the entire graph (required fields, duplicate stable IDs, role enum, one account per member, member/team and account/member references) before connecting or writing. MongoDB strict/error JSON Schema validators enforce shapes and role enum on subsequent inserts/updates; foreign-key enforcement across collections remains the writer's responsibility. Unique stable-ID indexes are partial on string IDs, preserving unrelated legacy records without IDs. Existing invalid unrelated records are not rewritten or removed; after validators are installed, any future update of such a record must meet the schema. Pre-existing duplicate string IDs or conflicting indexes fail the operation for manual review.

Accounts/teams use `_localSeed.source=179fc-local-domain-v1`; members retain `_mockImport.source=frontend/src/mocks/members.js:members`. Both commands delegate domain writes to this same seed, so an existing imported member is enriched with `teamId` in place, preserving its MongoDB `_id`. The importer also seeds teams/accounts; its remaining nine collection mappings are unchanged. Neither command prunes domain collections: stale records may still be referenced. A changed fixture upserts owned records by stable ID without deleting old records. An ID or account/member link owned by another source causes a failure before schema/data writes. Run one writer at a time: local standalone MongoDB provides no multi-collection transaction here. A database/index failure can leave partial schema or owned upserts; resolve the reported conflict and rerun. No automatic rollback or destructive cleanup is performed.

Run the separate offline and live suites documented in [`tests/database/README.md`](../../tests/database/README.md). Neither suite is wired into CI; backend tests keep `DATABASE_ENABLED=false`, and no MongoDB process or cloud database is started by CI.

## Safety and recovery

- Both commands refuse a URI other than `mongodb://` on a single `localhost`, `127.0.0.1`, or `::1` host. Multiple hosts, URI options, fragments, invalid ports and a URI path naming another database are rejected before connection. The driver is forced to `directConnection=True` to prevent replica topology discovery from contacting other hosts.
- The target database name must contain only letters/digits/underscore/hyphen, be at most 63 characters and end in `_local`. This rejects the normal production-like name space before any write begins.
- It imports the repository's synthetic frontend mock data only. It must never be pointed at real member data.
- Stop MongoDB with the service manager or console process selected during manual installation; this repository does not manage its lifecycle.
- To discard trial data, first confirm the local `DATABASE_NAME`, then use the MongoDB shell or administration tool to run `db.dropDatabase()` against that database. This is destructive; start MongoDB manually again before rerunning the importer.

This script is an import foundation, not a frontend-backend integration. The frontend continues to use its existing mock/localStorage adapters until a later feature connects it to APIs.
