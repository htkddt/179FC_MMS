# Backend

## Purpose

This directory contains the NestJS HTTP API for 179FC_MMS, including health/readiness, JWT sign-in and current-account endpoints.

## Stack

- NestJS
- TypeScript
- Node.js
- Official MongoDB Node.js driver

## MongoDB foundation

The backend uses the official MongoDB Node.js driver in `src/database/`. The Python tooling in `../scripts/database/` installs account/member/team validators and indexes and seeds a synthetic graph. `src/auth/` reads account credentials and issues/verifies access JWTs.

`DatabaseConfigModule` loads `backend/.env`, validates the database contract before providers are created, and reports only variable names in validation errors. `DatabaseClientService` connects with an explicit timeout, pings the configured database during startup, and closes its client when Nest shuts down. Startup fails with a fixed diagnostic category (TLS, DNS, authentication, authorization, network, selection timeout, or unknown); raw driver errors, topology, URI and credentials are never forwarded to application logs.

## Directory Structure

~~~text
backend/
├── src/
│   ├── app.config.ts      # Shared HTTP/ValidationPipe configuration
│   ├── app.controller.ts  # Health endpoint
│   ├── app.module.ts      # Root application module
│   ├── app.service.ts     # Health service
│   └── main.ts            # HTTP server bootstrap
├── nest-cli.json
├── package.json
├── tsconfig.build.json
└── tsconfig.json
~~~

## Run Locally

MongoDB local is a trial dependency. Install or start MongoDB manually using the method appropriate to the local machine, keep the service local to the machine, and ensure the URI and database name in `backend/.env` target that local instance. This repository does not provide a container configuration or manage the MongoDB process.

~~~powershell
Copy-Item backend/.env.example backend/.env
cd backend
npm ci
npm run build
npm run start:dev
~~~

- The development server listens on `http://localhost:3000` by default. `GET /health` is a liveness response and returns `200` when the Nest process is up. `GET /health/ready` pings MongoDB and returns `200` with `database: "ready"` only when the database is usable; it returns `503` with `database: "not_ready"` or `"disabled"` otherwise. Neither response includes a URI, topology, or credential.
- `backend/.env` is intentionally ignored. Do not add secrets to `.env.example`; its local URI is `mongodb://127.0.0.1:27017` and its local-only database name is `179fc_mms_local`.
- After Kiet Huynh has started MongoDB manually and reviewed the target database name, install the Python importer dependencies with `python -m pip install pymongo quickjs`, then run `npm run database:import-mocks` to import all current synthetic exports under `frontend/src/mocks/`. It is idempotent for imported records and refuses non-loopback URIs or a database name not ending in `_local`. See [`../scripts/database/README.md`](../scripts/database/README.md) for collection mapping and manual cleanup behavior.
- The frontend is not connected to backend APIs by this ticket. It continues to read browser/module mocks even after those same synthetic datasets are imported into local MongoDB.
- `npm run database:seed` (or `database:seed-local`) seeds 8 teams, 30 members and 30 accounts with stable IDs in a guarded loopback `_local` database. `accounts.role` remains separate from member job titles. `database:seed-deploy` instead initializes empty domain schema/indexes on an explicitly confirmed Atlas target. See [schema/ownership mapping](../scripts/database/README.md#accountmemberteam-schema-and-seed). Database CI checks read-only Atlas connectivity/readiness; Tester runs Python schema/seed/data correctness suites locally. Ordinary backend unit/artifact tests retain `DATABASE_ENABLED=false`.
- The backend requires Node.js 26.x. This major exceeds the MongoDB driver's minimum baseline and is pinned in `package.json` and the pull-request workflow so local, CI, and Vercel builds use the same major while Vercel applies minor and security patch updates.
- The Nest CLI currently requires TypeScript 6, which is pinned in `package.json`.
- Use the committed `package-lock.json` for repeatable installs.
- The API uses Nest's `ValidationPipe`, so `class-transformer` and `class-validator` are runtime dependencies.

## Atlas and environment configuration

The backend accepts both local `mongodb://` and Atlas `mongodb+srv://` through the same `DATABASE_URI` contract. Map a downloaded `MONGODB_URI` to `DATABASE_URI`; `MONGODB_USERNAME`/`MONGODB_PASSWORD` are not separate application settings. `DATABASE_NAME` is required even when a URI has no database path. Startup only connects/pings and never seeds or creates schema automatically.

| Environment | Template | Database | Boundary |
| --- | --- | --- | --- |
| Local / Vercel Development | `.env.example` | `179fc_mms_local` | Manually managed loopback MongoDB |
| Vercel Preview | `.env.preview.example` | `179fc_mms_preview` | Preview-only user and allowed backend egress |
| Vercel Production | `.env.production.example` | `179fc_mms` | Separate production user and allowed backend egress |

Use ignored `backend/.env` locally or server-side Vercel variables scoped to the correct environment. Set `DATABASE_ENABLED=true`, `DATABASE_URI`, `DATABASE_NAME` and `DATABASE_CONNECT_TIMEOUT_MS=5000` for the Vercel templates. The timeout must leave room for imports/cleanup within the platform's initialization budget; increasing a database timeout beyond that budget can hide the underlying failure behind an initialization timeout. Cloud URIs must be Secret variables; never prefix them `VITE_`/`NEXT_PUBLIC_` or commit values to examples. Environment changes apply to new deployments; configured variables alone do not verify a running deployment.

Runtime users need `readWrite` only on their database, scoped to the intended cluster. A one-time schema initializer needs collection/index/validator administration privileges; keep its credential separate and out of Vercel runtime configuration. Atlas CLI login does not authenticate a database connection. Permit the backend's actual egress in Atlas; a laptop allowlist does not authorize Vercel. Keep TLS verification enabled and avoid unrestricted network access.

From the repository root, use a private file made from the corresponding template, plus independent exact `DATABASE_DEPLOY_HOST` and `DATABASE_DEPLOY_NAME` confirmations:

```powershell
python scripts/database/seed-local.py --target deploy --env-file backend/.env.preview --dry-run
python scripts/database/seed-local.py --target deploy --env-file backend/.env.preview
```

Deploy defaults to empty `teams`, `members`, and `accounts` with 179FC-14's validators/indexes. It refuses any nonempty target database before schema changes. Synthetic cloud seed requires `--include-synthetic` and a confirmed `_preview` database; production synthetic seed is refused. The frontend mock importer remains local-only. See [deploy guards and recovery](../scripts/database/README.md#atlas-deploy-mode).

Verify `/health/ready` locally or `/api/health/ready` on Vercel; require HTTP `200` and `database: "ready"`. Metadata reads, green builds and configured variables are not cloud connectivity evidence. CI runs read-only Atlas smoke; local schema/seed/JWT correctness and Vercel deployment readiness remain separate checks.

`src/main.ts` exports a single startup Promise. Local startup initializes the database and calls `listen` automatically. With Vercel's `VERCEL=1`, it instead calls `app.init()` without opening a listener. The ESM Vercel entrypoint awaits that Promise and default-exports the native Express request handler for the platform's HTTP runtime. Relying only on the asynchronous listening side effect can leave server detection waiting even after Nest reports a successful database connection and startup. The Database smoke test exercises the local bootstrap; the Linux artifact test imports the actual bundled handler with application listening forbidden and serves real HTTP requests through the exported function.

When initialization fails, bootstrap closes the application and rejects that Promise with only the safe message. It must not resolve without a listener: doing so causes Vercel's detector to report an additional initialization timeout. Rejection does not repair external connectivity or make readiness pass. A `TLS_HANDSHAKE_FAILED` category identifies the failed stage, not a proven allowlist/password cause. Verify DNS, TCP, certificate/SNI negotiation and the actual source egress independently before changing network configuration. Never substitute Atlas shared infrastructure hostnames into the application's cluster URI.

Vercel's default outbound IPs are dynamic; allowing a laptop's `/32` does not cover Preview. [Static IPs](https://vercel.com/docs/networking/static-ips) require Pro/Enterprise and a paid add-on. Obtain approval for the network/cost option before enabling it; configure all assigned egress IPs in Atlas, then deploy a new Preview. Keep TLS verification and deployment protection enabled. A verified local TLS failure before authentication also needs investigation by the network owner or Atlas support; a Vercel network change alone does not prove that failure resolved. Use [Atlas connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/) and require a successful empty initializer plus exact-SHA Preview readiness before claiming cloud connectivity.

## Test Commands

Run all commands from `backend/` after `npm ci`.

~~~bash
npm run test:unit
npm run test:integration
npm test
npm run test:ci
npm run test:deployment
npm run test:database
npm run test:atlas
~~~

- `test:unit` runs isolated service checks without an HTTP server or external service.
- `test:integration` creates a Nest application and checks `GET /health` plus the production `ValidationPipe` behavior through its HTTP server. The test code does not call production `app.listen`; Supertest temporarily binds an OS-assigned loopback listener for each request and releases it when that request settles. The scripts set `DATABASE_ENABLED=false`, so the existing suite never uses the fixed production port `3000` or requires MongoDB.
- `npm test` runs both categories and returns a non-zero exit code when either suite fails.
- `test:ci` runs `npm run build` followed by the complete test suite as a local combined command. Backend CI instead has separate Build and Test jobs: Build runs `npm ci` and `npm run build`; Test uses `needs: build`, installs dependencies independently, then runs `npm test` and `npm run test:deployment`. The latter rebuilds `dist/` on the Test runner for packaging checks; build output is not shared between runners. Build failure skips Test without a condition override.
- `test:deployment` build backend rồi kiểm tra `vercel.json`, Backend/Frontend CI, việc gỡ GitHub Pages deployment actions/permissions và artifact Vercel thực tế. Glob `../tests/deployment/integration/*.test.mjs` chạy cả suite orchestration chung `ci-workflow.test.mjs`; suite này không chạy trong frontend `npm test`. Source nằm trong `../tests/deployment/integration/`, fixture dùng chung nằm riêng trong `../tests/deployment/fixtures/`; builder `@vercel/backends@28.0.0` chỉ là devDependency phục vụ regression test.

`test:database` remains a QA-local runner for `../tests/backend/integration/backend-readiness.test.ts`, `auth-mongodb.test.ts` and `auth-manual-account.test.ts`: it starts the real Nest module against a credential-free loopback URI, checks HTTP readiness plus JWT sign-in/current-account using disposable synthetic fixtures, verifies the manual provisioner's account through HTTP, and closes app/driver handles. It is excluded from ordinary `test:integration` and CI. Tester runs the Python schema/seed/data suites in `../tests/database/` with local MongoDB and records those results separately.

`test:atlas` is the separate Database CI smoke runner. It validates the independently confirmed Atlas SRV host and fixed non-production database `179fc_mms_preview` before constructing a client, starts the actual backend on an OS-assigned port, requires HTTP 200 and the exact readiness payload, and closes app/driver handles. Its only database command is `ping`; it performs no seed, migration, collection/index changes or member queries. All child runtime output is captured in memory; error/fatal, startup/readiness failures, absent success evidence, cleanup failure or the 30-second child timeout fail the command. Only sanitized categories and a verified success summary reach CI. See [Atlas CI setup and Tester evidence](../tests/backend/README.md#atlas-ci-smoke). Offline target/log guards and mocked-driver HTTP regressions run in `npm test`; they do not prove live Atlas access.

Tests use Node's built-in test runner with `ts-node/register` and the test-only compiler configuration. `test:ci` builds and runs the isolated Node suites; Database checks run separately. The integration script uses `cross-env` to expose `backend/node_modules` to the centralized tests on Windows and CI. Supertest uses an OS-assigned loopback listener. Production bootstrap and integration tests share `src/app.config.ts`.

The integration suite has a ten-second suite timeout and always calls `app.close()` after its cases. Supertest releases each temporary loopback listener when its request settles; the `after` hook's `app.close()` call closes the Nest application and remaining Nest handles. No fixed test port, database, production credential, or member record is used. Node's runner writes failures to standard output and creates no repository artifact. There is no coverage threshold or coverage claim yet because no coverage baseline has been established. Python database integration tests run separately under `../tests/database/` and are not represented as passing by these Node commands.

## Vercel Services and CI configuration

`../vercel.json` defines this directory as the `backend` NestJS Vercel service. Its public ingress is `/api/(.*)`, which Vercel forwards with the original path. With `VERCEL=1`, Nest owns the global `api` prefix, exposing `/api/health` and `/api/health/ready`; local execution retains `/health` and `/health/ready`. No service-scoped prefix transform is used. No service binding is declared because this backend does not make a runtime call to another Vercel service, and the frontend has no API integration yet.

Service dùng `entrypoint: "vercel.mjs"` và `outputDirectory: "."`. Entrypoint `.mjs` nhập `src/main.ts` để Vercel phát artifact ESM, giữ decorator metadata từ `tsconfig.json` và trace production dependencies trong layout theo repository. `nest build`, `start:prod`, CommonJS build local và business/bootstrap logic vẫn như trước. Nếu để builder tự dò `dist/`, output có thể bị flatten thành `/var/task/main.js` nhưng dependencies vẫn ở `/var/task/backend/node_modules/`, khiến Node không tìm được `@nestjs/common`. Chỉ giữ layout chưa đủ: CJS output có thể báo `ERR_REQUIRE_ESM` khi nạp NestJS 12 trên runtime không hỗ trợ `require(ESM)`. Entrypoint ESM giải quyết tương thích này mà không đổi package versions, Node pin, settings hoặc environment. Đối chiếu logic tại [build output selection](https://github.com/vercel/vercel/blob/main/packages/backends/src/build.ts) và [dependency tracing](https://github.com/vercel/vercel/blob/main/packages/backends/src/rolldown/nft.ts).

Regression test tạo fixture tạm chỉ gồm source, `dist/`, Vercel entrypoint, package metadata và production packages từ lockfile, gọi builder thật rồi kiểm tra resolve toàn bộ direct production dependencies từ handler. Trên Linux, test import artifact bằng `--no-require-module`, không có `NODE_PATH`, dùng `VERCEL=1` và `DATABASE_ENABLED=false`, cấm app tự mở listener khi import và yêu cầu default export là request handler. Fixture gọi handler qua HTTP thật: `/api/health` phải trả `200` và `/api/health/ready` trả `503` với `database: "disabled"`. Flag test tái hiện việc từ chối CJS `require(ESM)` đã quan sát trên Preview; không giả định hay thay đổi `NODE_OPTIONS` của deployment. Với cấu hình CJS cũ, smoke-test này phải FAIL `ERR_REQUIRE_ESM`. Listener fixture dùng port loopback do OS cấp và luôn được dừng; fixture được dọn sau test. Windows chạy kiểm tra layout nhưng bỏ riêng smoke-test vì upstream builder `28.0.0` tạo đường dẫn CJS shim sai separator; dùng WSL hoặc Backend CI để chạy phần đó. Ý nghĩa flag được mô tả trong [Node.js CLI](https://nodejs.org/api/cli.html#--no-require-module).

Preview lỗi đầu vào: `dpl_CgH2dkwH2KdqoasByxe9qgkJRg62`, SHA `3ed7e26dc8c1dc6d2786ff306a14ed192096e292`; build log xác nhận `nest build` thành công. Preview của fix chỉ được ghi PASS khi QA/CI xác minh cùng URL/full head SHA: Backend CI, Vercel checks và `/`, `/help`, `/api/health` đều đạt yêu cầu. Local artifact test không xác nhận deployment hay database production. Không đưa `.env` vào artifact; production cần cấu hình database hợp lệ, còn Preview health cô lập có thể dùng cấu hình `DATABASE_ENABLED=false` đã được chủ dự án cấp. Rollback về deployment đã xác minh; bỏ thuộc tính output trên có thể tái mở lỗi nên giữ gate cutover 179FC-53 đến khi smoke-test PASS.

Retest tại SHA `84ef59f3ff799dd0496d643a9a0574c43d0b4a86`, deployment `dpl_D5CgF5KuKZktwXVH7Mtx7mZi6PDR`: cả 6 checks SUCCESS nhưng `/api/health` trả `500 FUNCTION_INVOCATION_FAILED`; runtime ngày `2026-11-28T02:52:58Z` báo `ERR_REQUIRE_ESM` từ `backend/src/app.config.cjs` nạp `@nestjs/common/index.js`. `/` và `/help` trả `200`. Entrypoint ESM xử lý finding này; bỏ entrypoint có thể tái mở lỗi loader, nên rollback vẫn cần deployment đã xác minh và candidate mới phải qua QA/CI trên cùng PR #14.

`.github/workflows/runs.yml` triggers CI for active pull requests to `main` and calls `.github/workflows/backend-ci.yml` and `.github/workflows/frontend-ci.yml` through job-level `uses`. Both children accept only `workflow_call`; PR concurrency belongs to `runs.yml`, and all workflows grant only `contents: read`. Backend Build gates independent Test and Database jobs, each installing from `backend/package-lock.json`. Test retains unit, integration and deployment/artifact checks without Atlas secrets. Only the Database smoke step receives explicitly forwarded `ATLAS_CI_URI` and `ATLAS_CI_HOST`; missing configuration fails that job. There is no production deployment or secret/settings provisioning in this workflow. GitHub Pages deployment has been removed while Frontend CI remains active. Kiet Huynh owns CI read-only credential, independently confirmed preview target, runner network access, and operational release configuration.

Backend Build, Test and Database explicitly checkout `${{ github.event.pull_request.head.sha || github.sha }}` and run `Verify checked out revision` before Node setup or dependency installation. The step logs the expected and checked-out full SHA and stops the job on a mismatch; non-PR callers fall back to the event SHA. Tester must compare these log values with the full PR head used for Local/Preview QA. A green check associated with a head is insufficient if its checkout log names another commit.

## Stop and clean up local MongoDB

Stop MongoDB using the service manager or console process selected during manual installation. The repository does not manage this lifecycle.

To destructively clear trial data, first verify that the local `DATABASE_NAME` is the intended target. Then use the MongoDB shell or administration tool to run `db.dropDatabase()` against that database. This removes all data in the selected database; start MongoDB manually again and optionally rerun `npm run database:import-mocks` when a fresh synthetic dataset is needed.

## JWT sign-in design reference — 179FC-15

The [Sign-in integration handoff](../designs/Sign-in/Sign-in.md#jwt-integration-handoff--179fc-15) defines the design boundary and acceptance cases. The [implemented contract below](#jwt-sign-in-and-current-account-179fc-15) documents the actual endpoints, DTO limits, hash format, JWT configuration and tests. Vercel paths gain `/api`; the frontend still uses its demo session.

179FC-14 provides stable account `id`, `memberId` and legacy `club_admin` / `member` roles. WEB-15 adds optional login aliases and password hashes without default-password seed accounts. WEB-16 adds the refresh/logout lifecycle below. WEB-17 extends account/JWT/schema validation to `club_admin`, `coach`, `media`, `member` and installs global RBAC. OAuth and frontend integration remain separate scope. WEB-22's read-only non-production Atlas smoke is integrated; its Database CI result must be verified on each new full PR head SHA.

## Planned Flow

1. Define the member domain model, authentication model, and permissions.
2. Add versioned modules for members, roles, and organization administration on the MongoDB foundation.
3. Integrate request validation, observability, and OpenAPI documentation.
4. Expose an authenticated integration boundary for the chatbot service.

## Organization and Employees integration handoff

The frontend now supports cross-team member transfers from the Organization canvas and the member ellipsis menu. Both use the async `transferMemberTeam({ memberId, targetTeam })` adapter in `frontend/src/features/employees/api/membersApi.js`. It currently writes a partial team update to the shared browser profile store; the backend exposes health/authentication endpoints but no membership transfer API.

The full [proposed contracts and client synchronization sequence](../frontend/README.md#organization-backend-integration-contract-proposed-not-implemented) define future team/member reads, `PATCH /v1/members/:memberId/team`, and personal chart preferences. These are proposed endpoints, not implemented routes.

Implementation requirements:

1. Return a stable team catalog including empty teams. Use team IDs in persisted membership and API payloads instead of mutable display names.
2. Authorize and validate transfers on the server, check the expected record revision, and atomically update membership, source/destination counts, revision, timestamps and an audit entry. Return the authoritative member and affected team counts. Preserve avatar, phone, birth date, role and unrelated fields; a transfer is a partial mutation.
3. Have Organization, Employees and Employee profile consume the same canonical member store. Invalidate/update list/detail/team/group caches after success and broadcast/refetch changes for other active clients. Reject stale profile saves rather than silently overwriting a newer transfer.
4. Keep personal chart positions, scale/collapse/hidden preferences and Reset layout separate from membership. Hiding/collapsing/resetting the diagram must never delete a team, remove members or revert a transfer.
5. Support idempotent retries, invalid/deleted destination handling, failed-write rollback and conflict refetch. Add transaction, authorization, concurrency, preserved-field, empty-team and response-consistency tests under `tests/backend/`.

## JWT sign-in and current account (179FC-15)

Local endpoints gain `/api` on Vercel:

| Endpoint | Input | Success |
| --- | --- | --- |
| `POST /v1/auth/sign-in` | JSON `{ "identifier": "email-or-username", "password": "..." }` | `200` with `accessToken`, `tokenType: "Bearer"`, `expiresIn` (seconds), plus WEB-16's `refreshToken`, `refreshExpiresIn`, `sessionId` |
| `GET /v1/auth/me` | `Authorization: Bearer <access-token>` | `200` with exactly `id`, `role`, `memberId` from a fresh account lookup |

Identifiers are trimmed and lowercased, then must match `^[a-z0-9][a-z0-9._+@-]{0,253}$` (1–254 ASCII characters). Email and username are aliases in one account `loginIdentifiers` array (1–2 distinct canonical strings). A unique partial multikey index across that shared namespace prevents email/username collisions across accounts. Authentication also refuses ambiguous matches if legacy data predates the index. Account IDs and member links use stable domain IDs, not MongoDB `_id`. Passwords are 1–1024 UTF-16 code units; case, Unicode and leading/trailing whitespace are preserved. Reject missing/null/non-string fields and unknown properties before account lookup. Registration, credential write endpoints, OAuth and UI integration remain separate work. The frontend retains its demo session.

`passwordHash` is optional for legacy accounts. Explicit provisioning must use `hashPassword` from `src/auth/password.ts` (compiled as `dist/auth/password.js`), with a private password supplied by the provisioning caller. Format: `scrypt$131072$8$1$<32 lowercase hex salt characters>$<128 lowercase hex derived-key characters>`. It uses Node's asynchronous scrypt, N=131072, r=8, p=1, 16 random salt bytes, 64 derived bytes, and 256 MiB maximum memory. Verification uses `timingSafeEqual`; unknown accounts and unusable/missing hashes still perform a dummy derivation with the same work factors. See [Node crypto documentation](https://nodejs.org/api/crypto.html). Provisioning must normalize aliases with the same rule and ensure `memberId` references a valid member; the authentication API performs no credential/member writes. Never derive credentials from member profile data. Seed accounts receive no default password. Reseeding preserves explicitly provisioned account credentials.

Install updated schema/indexes on a guarded local target using `npm run database:seed-local`; this uses only repository synthetic data. Optional credential fields are validated on future writes. Review and resolve existing invalid credential fields or duplicate aliases before applying DDL; startup does not migrate data or create indexes. Cloud schema changes, provisioning and environment changes require their separate authorized operation. The disposable test below provisions a synthetic account and removes only its generated UUID database; it creates no reusable demo login.

| Configuration | Contract |
| --- | --- |
| `JWT_SECRET` | Private server-only random signing material, at least 32 UTF-8 bytes and not blank; no default. Use separate secrets per environment and keep them out of logs, source and `VITE_` variables. |
| `JWT_ACCESS_TTL_SECONDS` | Integer 60–3600, default 900. |

Missing `JWT_SECRET` leaves health/readiness available but makes token issuance and verification return safe `503 AUTH_UNAVAILABLE`; an explicitly empty/short/blank secret or invalid TTL fails application construction with variable names only. No token can be issued without valid configuration. HS256 is the only accepted algorithm. Tokens contain `sub` (stable account ID), one of the four account roles, `iat`, `exp`, `iss: "179fc-mms"` and `aud: "179fc-mms-api"`. Verification requires correct signature, issuer/audience, integer timestamps, valid role, nonempty string subject, expiry, no future issued-at/not-before, and a lifetime no longer than 3600 seconds. The guard reads the current persisted account once per protected request; token role claims never decide permissions. Deleted accounts or unknown persisted roles receive `401`; existing valid Admin/Member tokens remain compatible. JWT options follow the [jsonwebtoken API](https://www.npmjs.com/package/jsonwebtoken).

Auth and protected-route errors contain exactly `statusCode`, `code`, `message`; no submitted values, validation field names, raw driver errors or token details. Auth and guard-protected responses set `Cache-Control: no-store`. The global error filter also covers auth parser errors, including malformed JSON and oversized bodies, and sanitizes errors from protected handlers outside the auth path. Public health/readiness and unmatched URLs retain their existing response behavior. This code does not log credentials, hashes, signing keys, database documents, Authorization headers or issued tokens.

| Status / code | Meaning |
| --- | --- |
| `400 VALIDATION_ERROR` | `Check your sign-in details.`; missing/invalid payload or malformed JSON |
| `401 INVALID_CREDENTIALS` | `Email or username, or password is incorrect.`; unknown account, wrong password, missing/unusable hash or ambiguous account |
| `401 UNAUTHENTICATED` | `Please sign in to continue.`; absent/malformed header, invalid/expired JWT or missing current account |
| `403 FORBIDDEN` | `You do not have permission to perform this action.`; missing/invalid policy, wrong role or failed ownership |
| `413 PAYLOAD_TOO_LARGE` | Body exceeds the HTTP parser limit; safe sign-in message |
| `503 AUTH_UNAVAILABLE` | `Sign-in is temporarily unavailable. Try again.`; missing signing configuration, disabled/unavailable MongoDB or derivation failure |
| `500 INTERNAL_ERROR` | Generic retry message; unexpected auth failure |

Self-check from `backend/` with Node 26:

```powershell
npm run test:ci
$env:DATABASE_URI = 'mongodb://127.0.0.1:27017'
$env:DATABASE_NAME = '179fc_mms_ci_local'
$env:DATABASE_TEST_URI = 'mongodb://127.0.0.1:27017'
npm run test:database
```

The local database runner requires Python plus `../tests/database/requirements.txt`. It combines actual bootstrap readiness with HTTP → MongoDB → password/JWT → response checks, including schema/index rejection, normalized aliases, exact public account projection, deleted accounts and outages. Run `tests/database/` as documented there for seed regression. Database CI separately runs `npm run test:atlas` with read-only non-production Atlas configuration from WEB-22; it never seeds or runs local correctness tests. Ordinary unit/integration runners include both auth checks and the isolated Atlas regression suite. Local results do not establish Atlas CI PASS; Tester must verify the Database job and clean smoke logs on the new full PR head SHA.

## Refresh-token lifecycle (WEB-16)

Each successful sign-in now creates an independent persistent session (one token family). Existing `accessToken`, `tokenType` and `expiresIn` keep their WEB-15 meaning, and `/me` keeps exactly `id`, `role`, `memberId`. Clients must accept the three additive sign-in fields below; clients that enforce the old exact three-field response must update their response parser.

| Endpoint | Input | Success |
| --- | --- | --- |
| `POST /v1/auth/sign-in` | Existing credentials | `200` with exactly `accessToken`, `tokenType`, `expiresIn`, `refreshToken`, `refreshExpiresIn`, `sessionId` |
| `POST /v1/auth/refresh` | JSON `{ "refreshToken": "<opaque-token>" }` | `200` with the same six fields and a new access/refresh pair; `sessionId` stays the same |
| `POST /v1/auth/logout` | JSON `{ "refreshToken": "<opaque-token>" }` | `204`, empty body; revokes this family using its current or any previously consumed token |
| `POST /v1/auth/revoke` | Bearer access JWT and JSON `{ "sessionId": "<uuid-v4>" }` | `204`, empty body; revokes only a session owned by the current persisted account |

Vercel routes gain `/api`. Request objects accept only the documented fields. Refresh tokens are exactly 80 ASCII characters: Lowercase UUID v4, a dot and 43 base64url characters generated from 32 cryptographically random bytes. They are opaque credentials, not access JWTs. No token is accepted in a URL or query string. Revoke accepts a UUID v4. Invalid payloads return the existing safe `400 VALIDATION_ERROR`; malformed JSON, oversized bodies and all success/error responses retain the auth envelope and `Cache-Control: no-store`.

Refresh with an unknown, expired, revoked, consumed or rotation-limited token returns exactly `401 UNAUTHENTICATED` / `Please sign in to continue.` Reuse also revokes the whole family, including its current descendant. A forged token with a known session ID cannot revoke that session because a current/used hash must match. Logout is idempotent: An already revoked, expired/deleted or unknown well-formed token returns the same `204`; a consumed token can still terminate its family. Revoke requires a valid access JWT and a fresh current-account lookup, and returns identical `204` responses for owned, missing, already revoked and other-account session IDs without modifying other accounts. Driver outages return safe `503 AUTH_UNAVAILABLE`; retry deliberately. No error reveals expiry, reuse, family or token details.

`JWT_REFRESH_TTL_SECONDS` is an integer from 3600 to 2592000 (one hour to 30 days), default 604800 (seven days). Invalid values fail construction with only the variable name. `refreshExpiresIn` is the remaining whole seconds of this family's original absolute expiry; refresh never extends it. Each family allows 1000 successful rotations, then the next refresh revokes it and requires sign-in. Missing signing configuration blocks sign-in/refresh before persistence; logout needs only its refresh credential and a working database.

MongoDB `refresh_sessions` stores `_id` (random session UUID), `accountId` (stable account ID), `currentHash` (SHA-256 of the complete token), `usedHashes`, `rotations`, `createdAt`, `expiresAt` and nullable `revokedAt`. It never stores the raw token, access JWT or password. Hashes are sufficient because the secret has 256 bits of randomness. Used hashes are retained until family expiry for replay detection; a 1000-entry cap bounds the document. JSON Schema forbids extra fields/raw tokens. `_id` is unique, `accountId` is indexed and `expiresAt` has a zero-second TTL index. Revoked documents remain until their original expiry; TTL removal is asynchronous, while the refresh query enforces expiry immediately.

Refresh first reads the active session's account ID without modifying its hashes, then looks up the current account. A transient account-read failure returns `503` before rotation, leaving the token/family unchanged so it can be used after recovery. A missing account revokes the matching family and returns `401`. Only after account lookup succeeds does rotation use `findOneAndUpdate`, rechecking the current hash, active state, expiry and rotation count. It atomically replaces the current hash and appends the consumed hash. Logout/revoke during account lookup are therefore rejected by the later CAS; a stale session read cannot undo revocation. Reads target the primary and writes use majority acknowledgement with a five-second operation timeout. No multi-document transactions or replica set are required. Two concurrent requests using the same token produce at most one success; the loser treats the consumed token as reuse and revokes the winner's family. A successful response can therefore contain a subsequently revoked refresh token. Clients must serialize refreshes across callers/tabs. A lost response or ambiguous write timeout can still consume a token; do not automatically retry refresh with the old token. A deliberate retry may detect reuse and require sign-in. There is no replay grace period.

**Access JWT revocation boundary:** Existing WEB-15 JWT claims and verification stay unchanged. Logout/revoke/reuse stop refresh immediately but access JWTs already issued remain valid until their own expiry (default 900, maximum 3600 seconds), subject to current-account existence. This also applies to legacy JWTs with no session identifier. Immediate access-token invalidation and all-session administration require separate work. Refresh re-reads the account and its current role; a deleted account is refused and its family revoked.

Transport is explicit JSON over HTTPS in deployed environments. The backend sets no refresh cookie and the frontend remains a demo. A future native/server client must keep tokens in private memory or an OS/server credential store. Browser integration must choose its protected storage and CSRF strategy before persisting refresh credentials; do not copy them into demo `localStorage`, URLs, analytics or logs. The response's `no-store` header does not protect against XSS or external request-body logging; infrastructure logs must redact auth payloads and Authorization. On refresh success continue the current task. On `401`, require sign-in with the safe message. Network/`503` errors identify service failures rather than expired sessions; account-read failures preserve the token, while lost responses or ambiguous writes require the recovery caution above. Claim server logout only after its acknowledgement.

Schema/index setup remains an explicit operation: The guarded Python seed/empty initializer now installs the session validator, account index and TTL index without creating session records or rewriting existing sessions. Startup makes no DDL changes. Apply the initializer to a confirmed empty target, or the existing guarded local seed to a reviewed synthetic local target. Nonempty cloud targets need an owner-authorized migration using `schema_for('refresh_sessions')` and those indexes; do not run a synthetic seed on Production. No cloud migration, environment change or deployment is performed by this implementation. Without the TTL index, expiry is still enforced during refresh but old records are not automatically removed.

Run `npm run test:ci`, `npm run test:database` against disposable loopback MongoDB, and the opt-in Python database regression suite. `integration/refresh-mongodb.test.ts` tests real HTTP, strict schema/hash-only storage, cleanup-index configuration, expiry, rotation limits, reload persistence, replay, forged tokens, independent families, logout/revoke ownership, fresh account role/deletion, five-way concurrent refresh and logout/revoke races. It also injects a one-shot account-read outage, checks the complete session document is unchanged on `503`, then refreshes successfully after recovery, and pauses account lookup while logout/revoke invalidate the session before CAS. HTTP validation/outage tests remain isolated in the ordinary runner. Per Kiet's WEB-16 clarification, pre-merge QA uses Local and the candidate's Preview deployment; record the full deployment SHA and inspect only redacted hash/state evidence. Production verification belongs after an authorized release and is not a pre-merge gate. Local tests and read-only Atlas readiness do not establish deployed lifecycle correctness; no production smoke is claimed here.

## Manual synthetic local account

Use this walkthrough after Tester records QA and CI PASS on the current conflict-free PR head. The ordinary test fixture deletes its account/database on completion. The explicit manual provisioner instead leaves one isolated synthetic login available for your own local session.

From the repository root, with MongoDB already running on loopback and Python requirements installed:

```powershell
python scripts/database/provision-jwt-local.py
```

Enter your own private password at the hidden prompts. The identifier is `jwt-manual@example.invalid` (or `jwt-manual`), role `member`; there is no supplied/default password. The command touches only `179fc_jwt_manual_local`, refuses unrelated records, and can be rerun to rotate the password. [Provisioning guards](../scripts/database/README.md#manual-synthetic-jwt-login) describe the full boundary.

In a dedicated PowerShell terminal, from `backend/`, start this exact local target. The randomly generated signing key is captured into that process environment and must remain private:

```powershell
$env:DATABASE_ENABLED = 'true'
$env:DATABASE_URI = 'mongodb://127.0.0.1:27017'
$env:DATABASE_NAME = '179fc_jwt_manual_local'
$env:JWT_SECRET = python -c "import secrets; print(secrets.token_urlsafe(48))"
$env:PORT = '3000'
npm run build
npm run start:prod
```

In another private PowerShell terminal, re-enter the password you chose, capture the token in memory, and request the current account:

```powershell
$manualPassword = Read-Host 'Synthetic password' -AsSecureString
$manualCredential = [System.Net.NetworkCredential]::new('', $manualPassword)
$manualBody = @{ identifier = 'jwt-manual@example.invalid'; password = $manualCredential.Password } | ConvertTo-Json
$manualToken = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:3000/v1/auth/sign-in' -ContentType 'application/json' -Body $manualBody
Invoke-RestMethod -Uri 'http://127.0.0.1:3000/v1/auth/me' -Headers @{ Authorization = "Bearer $($manualToken.accessToken)" }
Remove-Variable manualPassword, manualCredential, manualBody, manualToken
```

Expected current-account fields are exactly `id: account-jwt-manual-member`, `role: member`, `memberId: jwt-manual-member`; neither password/hash nor token is printed by the walkthrough. Avoid shell transcripts or verbose request logging. Changing the backend signing key invalidates previously issued tokens. Stop the foreground server with Ctrl+C and close its terminal to discard the private environment. Cleanup of the dedicated manual database is deliberate, using the existing local database cleanup guidance; the provisioner never deletes data.

This verifies backend API access. The frontend sign-in form still creates its separate demo session. This workflow does not write to Preview; a Preview login needs approved provisioning, exact deployment/head verification and a private credential channel.

## RBAC implementation contract — WEB-17

`AuthModule` registers `AccessPolicyGuard` through `APP_GUARD`, covering all controllers imported into `AppModule`, including future feature modules. Import shared decorators from `src/auth/access-policy.ts`:

| Decorator | Policy |
| --- | --- |
| `@Public()` | No authentication lookup, even if a malformed Bearer token is supplied |
| `@Authenticated()` | Any valid current account in the four-role enum |
| `@Roles('club_admin', 'coach')` | OR within the explicit role list; no implicit Admin bypass |
| `@OwnedBy('account', Resolver)` with `@Roles(...)` | Role AND server-resolved owner equals account `id` |
| `@OwnedBy('member', Resolver)` with `@Roles(...)` | Role AND server-resolved owner equals `memberId` |
| `@Principal()` parameter | Frozen server-created `{ id, role, memberId }`; use in protected handlers |

A method declaration replaces the entire controller policy, including ownership. Without a method declaration, the controller policy is inherited. Missing policy, empty/unknown roles, conflicting or repeated base decorators, malformed metadata, standalone ownership, or an unavailable resolver deny access. Protected/default-deny routes authenticate first (`401`), then check policy/roles/ownership (`403`). Invalid current account roles are `401`; database/auth outages are `503 AUTH_UNAVAILABLE`. `/me` returns the guard's principal without a second account lookup. `request.user`, request fields, browser storage, member job titles and JWT role claims do not grant permissions.

Ownership resolvers extend `OwnershipResolver`, are singleton `@Injectable()` providers registered in an imported feature module, and implement `resolve(request, principal): Promise<string | null>`. Validate the resource lookup key and load the owner from a trusted repository; return the account or member owner ID according to the declared namespace. Return `null` for missing resources/owners. Throw a safe service error for dependency outages; unexpected errors are sanitized to `500`. Never return client-supplied owner fields. Future mutations must also check owner/permission at the write boundary when ownership can change concurrently.

`GET /health`, `GET /health/ready`, `POST /v1/auth/sign-in`, `POST /v1/auth/refresh` and `POST /v1/auth/logout` are explicitly public to the access-JWT guard. Refresh/logout still validate the supplied refresh token through WEB-16's service/repository; an expired or absent access JWT must not block refresh-token authentication. `GET /v1/auth/me` and `POST /v1/auth/revoke` are authenticated for all four roles. Revoke uses the guard's principal once and the repository enforces account ownership, preserving WEB-16's idempotent `204` for unknown/other-account sessions without revealing their existence. Vercel adds `/api`. No business permissions or production demonstration endpoints are added. The [design contract](../designs/Access/RBAC.md) contains the baseline permission matrix and future frontend integration states; frontend login/UI integration remains separate work.

### Existing database validator and synthetic QA

Deploying code does not update an existing MongoDB validator. After privately reviewing the target and setting `DATABASE_ENABLED=true`, `DATABASE_URI` and `DATABASE_NAME` in the operator's environment, run from the repository root:

```powershell
python scripts/database/update-rbac-schema.py --target local
```

This accepts loopback `_local` databases, checks all existing accounts against the new schema and only runs `collMod` on `accounts`; it never changes documents, grants roles, reseeds, or creates indexes. Resolve invalid legacy documents privately before retrying. For an authorized Preview operation, use `--target preview` with independently confirmed `DATABASE_DEPLOY_HOST` and `DATABASE_DEPLOY_NAME`; it requires verified Atlas TLS and an exact `_preview` target. Production is refused. These commands do not load `.env` implicitly. Cloud migration/provisioning requires the separately authorized operator; CI remains read-only.

For a persistent **local-only** synthetic four-role fixture, start loopback MongoDB and run `python scripts/database/provision-rbac-local.py`. It prompts privately for each password, accepts only `179fc_rbac_manual[_tag]_local`, refuses unrelated records before writes, installs schema/indexes and creates four account/member pairs. Identifiers are `rbac-<role>@example.invalid`, account IDs `account-rbac-<role>` and member IDs `rbac-<role>`. All member titles are `Player`, independent of account roles. Reruns accept `refresh_sessions` only for these fixture accounts and revoke their active families when rotating passwords; no default password exists. Unrelated sessions are refused before writes. Start the backend using this exact database and a private signing key as in the manual JWT walkthrough above. Do not seed the shared member fixture over these accounts, since that seed deliberately retains its original Admin/Member assignments.

Preview QA uses four separately provisioned synthetic accounts in the confirmed Preview database, one for each stored role, with valid synthetic member links and normalized unique aliases. The authorized operator supplies private hashes using `hashPassword` and credentials through a private channel; never copy real members, reseed an existing Preview database, or post passwords/tokens on the ticket. Apply the validator first, verify the deployment's full PR head SHA, then test sign-in and `/api/v1/auth/me` for all four persisted roles. No cloud writes are part of the local self-check. Role/ownership/default-deny test controllers exist only under `tests/backend/` and must not be deployed to demonstrate permissions.

`npm run test:ci` includes the four-role HTTP matrix, public inventory, global default-deny, policy conflicts/overrides, ownership, spoofing, no-store, safe errors and `/api` prefix checks. `npm run test:database` uses real loopback MongoDB, a UUID database, the real password/JWT/repository flow and synthetic resources to check all four stored roles, stale claims, title changes, ownership, invalid/deleted accounts and outages; it cleans up its database. Run the opt-in Python suite documented in [database tests](../tests/database/README.md) for validator migration, provisioning and legacy seed regressions. QA Local, Preview and CI evidence must refer to the same full candidate SHA; local self-check does not establish Preview or CI PASS.

## Test Location

Do not add test source to this directory. All backend unit, integration, and end-to-end tests must be created in `../tests/backend/`.

See [`../tests/backend/README.md`](../tests/backend/README.md) for backend test categories, lifecycle, synthetic-data policy and artifact policy. MongoDB integration checks live separately under [`../tests/database/`](../tests/database/README.md); backend Node commands do not run them.

## Documentation Rule

Update this README whenever backend code, endpoints, dependencies, environment variables, commands, or data flows change. Also update the root README when the change affects the entire repository.
