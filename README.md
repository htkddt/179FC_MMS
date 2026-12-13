# 179FC Member Management System

## Overview

179FC Member Management System (179FC_MMS) is a web application for managing members in the 179FC organization. The repository is organized as a small multi-service workspace so that the user interface, API, virtual-assistant service, automation, designs, and test assets can evolve independently.

## Repository Layout

~~~text
179FC_MMS/
├── frontend/           # React web application
├── backend/            # NestJS API
├── chatbot/            # Planned FastAPI virtual-assistant service
├── designs/            # Figma exports and design assets
├── scripts/            # Project automation
└── tests/              # All test source, grouped by component
~~~

## Tech Stack

| Area | Technology | Status |
| --- | --- | --- |
| Web client | React, React Router, JavaScript, JSX, CSS, Vite | Feature development |
| API | NestJS, TypeScript, official MongoDB Node.js driver | MongoDB foundation, JWT sign-in and current-account API |
| Virtual assistant | Python, FastAPI | Planned |
| Testing | Node test-runner checks under `tests/frontend/`, `tests/backend/`, and `tests/deployment/`, plus Playwright Organization flows under `tests/frontend/` | Initial coverage; frontend and backend CI run on pull requests |
| Automation | Python scripts for new or modified automation | Planned |

## References

- [React documentation](https://react.dev/)
- [Vite documentation](https://vite.dev/)
- [NestJS documentation](https://docs.nestjs.com/)
- [FastAPI documentation](https://fastapi.tiangolo.com/)

## Operations

### Organization workspace

- `/organization` has a full-width Search field beside the team filter, a plain chart canvas, per-team headers/controls, overview counts and a Teams panel. The two view tabs, Team connections caption, dotted grid, subtitle and application right-click menu are removed.
- Every member is a draggable component. The ellipsis button opens **Profile**, **View team**, **Move to team**, and **Reset position**. Profile opens `/employees/:memberId`.
- Each team supports card zoom, collapse/expand, hide/show and an enlarged focused chart. Global zoom/fit/expand and Reset layout are also available. Hidden/collapsed teams retain their members and counts; empty teams remain valid destinations.
- Dropping a member on a different team or choosing Move to team updates the shared member record. Organization, Employees and Employee profile read that same `team`, including across open directory tabs. Other profile fields and the role/job title are preserved. A failed save leaves the old team intact and shows an error. Dragging within the same team changes only chart placement.
- Current persistence is browser-local: canonical profile/team fields, chart offsets and personal team-view preferences are stored separately. Resetting/hiding/zooming the chart never reverses membership changes. The assistant remains a labelled icon and chat panel without a launcher tooltip.
- The [Organization implementation and proposed backend contracts](frontend/README.md#organization-implementation) document all interactions, state keys, the shared transfer adapter, proposed APIs, concurrency/error handling and required cache updates for future integration. No membership API has been implemented on the backend yet.
- Run `npm test` and `npm run test:browser` from `frontend/`. See [frontend test setup](tests/frontend/README.md) and [Organization UX](designs/Organization/Organization.md).

### MongoDB local trial, backend, and frontend

MongoDB local is a trial foundation. This repository does not provide a container configuration or another managed database runtime. Kiet Huynh must install or start a local MongoDB instance using the method appropriate to the machine, keep it local to the machine, and configure `backend/.env` before starting the backend.

Create the ignored backend environment file, review its local-only values, and start the backend and frontend in separate terminals:

~~~powershell
Copy-Item backend/.env.example backend/.env
cd backend
npm ci
npm run start:dev
~~~

~~~powershell
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5173
~~~

Verify the API liveness at `GET http://127.0.0.1:3000/health` and database readiness at `GET http://127.0.0.1:3000/health/ready`. The former shows the Nest process is up; the latter returns `200` only when MongoDB can be pinged and otherwise returns `503` without exposing connection information.

After Kiet Huynh has started MongoDB manually and reviewed the target database name, install the Python importer dependencies with `python -m pip install pymongo quickjs`, then run the optional `npm run database:import-mocks` command from `backend/`. It copies synthetic mock datasets into local collections with guarded, repeatable upserts. It does not connect the frontend to the backend: the frontend remains mock/localStorage-based until a future API integration feature changes it. See `backend/README.md` and `scripts/database/README.md` for the complete environment contract, collection mapping, and manual cleanup warning.

`npm run database:seed` / `database:seed-local` installs local MongoDB validators/indexes and seeds 8 teams, 30 members and 30 accounts. Stable IDs, account/member/team relationships and ownership guards come from 179FC-14. `database:seed-deploy` uses the same Python entrypoint to initialize empty Atlas schema/indexes on an independently confirmed target; synthetic cloud data requires explicit preview-only opt-in. See [schema, ownership and recovery](scripts/database/README.md#accountmemberteam-schema-and-seed) and [Atlas environment setup](backend/README.md#atlas-and-environment-configuration). Backend CI's Database job checks only Atlas non-production connectivity/readiness, with no seed, migration, schema validation or cloud writes. Tester runs [database correctness checks locally](tests/database/README.md). Ordinary Node/artifact tests keep their database-disabled isolation. Authentication endpoints are described below.

Stop MongoDB with the service manager or console process used for Kiet Huynh's manual installation. To destroy trial data, first confirm the intended local `DATABASE_NAME`, then use the MongoDB shell or administration tool to run `db.dropDatabase()` against that database. This operation is destructive and is not performed by this repository.

The backend exposes sign-in, current-account, refresh, logout and session revoke endpoints under `/v1/auth` (`/api` prefix on Vercel), with MongoDB account lookup, scrypt password verification and expiring HS256 access JWTs. WEB-16 adds hash-only persistent refresh families with atomic rotation and replay revocation; sign-in returns three additional session fields. WEB-17 enforces global default-deny RBAC for four persisted account roles. Refresh/logout authenticate their refresh token without requiring an access JWT; revoke uses the guard's principal and checks session account ownership. Logout/revoke stop refresh while issued access JWTs retain their short expiry. Configure a private `JWT_SECRET`, explicitly provision credentials and install session schema/TTL indexes before rollout; legacy seed accounts have no default password. See [backend authentication contract and tests](backend/README.md#refresh-token-lifecycle-web-16). Frontend session integration remains separate work. WEB-22's read-only Atlas Database CI is integrated and must pass on the current full PR head independently of local correctness checks. After QA/CI PASS, follow the [private-password synthetic local account walkthrough](backend/README.md#manual-synthetic-local-account) for manual API testing.

### Temporary frontend demo access

- Vercel is the configured production deployment target for the frontend and backend services. This configuration does not make the application an operational production service.
- Guest access is the default: `/dashboard`, Posts, Settings, Help, and 179 Assist remain visible without a session. `/employees`, `/employees/:memberId`, and `/organization` redirect guests to Sign-in and retain the intended internal destination. Clicking **Sign in to 179FC** creates a mock Club Admin session in the browser tab?s `sessionStorage`; email and password values are not validated or transmitted. Logout clears that session and returns to the guest Dashboard.
- The frontend demo session provides no enforced server access boundary. Backend JWT endpoints require separately configured signing material and provisioned accounts and are not connected to that demo session. Do not enter real account credentials, member data, or other personal/sensitive information in the demo.
- Before using the application operationally or with real accounts/member data, replace demo access with real account lookup, credential verification, session handling, authorization, role/permission enforcement, and server-side persistence.

### Where Post Create is implemented

- Post Create and Post Edit share [`frontend/src/features/posts/pages/PostEditorPage.jsx`](frontend/src/features/posts/pages/PostEditorPage.jsx).
- There is no separate `PostCreatePage.jsx`. [`frontend/src/app/router.jsx`](frontend/src/app/router.jsx) routes `/posts/new` and `/posts/:postId/edit` to that component. 
- It uses `isNew = !postId` to select Create when the route has no post ID, or Edit when an ID is present. - Post Details uses the separate [`PostDetailsPage.jsx`](frontend/src/features/posts/pages/PostDetailsPage.jsx).
- The shared editor contains the form and `submit(mode)` logic.
- Its mock persistence is in [`postsApi.js`](frontend/src/features/posts/api/postsApi.js), editor content handling is in [`postContent.js`](frontend/src/features/posts/postContent.js), and styles are in [`post-workflow.css`](frontend/src/styles/post-workflow.css).
- The adapter stores posts in the current browser's `localStorage`, scheduled publication occurs on the next collection read after the scheduled time, and visibility is not enforced by a backend.
- See [Post Create and Post Edit implementation](frontend/README.md#post-create-and-post-edit-implementation) for the route, design, and file map.
- Changes to the shared editor should be checked in both Create and Edit modes.

### Build

- Frontend

   ~~~powershell
   cd frontend
   npm ci
   npm run build
   ~~~

### Pull-request CI orchestration

- `.github/workflows/runs.yml` is the single entrypoint for active pull requests targeting `main` (opened, synchronized, and reopened). Its Backend CI and Frontend CI jobs call `backend-ci.yml` and `frontend-ci.yml` through job-level `uses`; both child workflows expose only `workflow_call` so they do not create duplicate PR runs. Add future CI workflows as reusable calls in `runs.yml`.
- All five reusable jobs explicitly checkout `${{ github.event.pull_request.head.sha || github.sha }}`. For pull requests, this is the immutable PR head reviewed by QA; non-PR callers use their event SHA. Before Node setup or dependency installation, each job logs expected and actual full revisions and fails if `git rev-parse HEAD` differs. Record this verification step with the full PR head when collecting QA/CI evidence. See [the checkout action's PR head example](https://github.com/actions/checkout#checkout-pull-request-head-commit-instead-of-merge-commit).
- `frontend-ci.yml` has sequential **Build** and **Test** jobs. Test requires a successful Build. Build installs from `frontend/package-lock.json` and produces the root-path Vite production build; Test runs `npm test`, installs Playwright Chromium, then runs `npm run test:browser`.
- `backend-ci.yml` also has **Build** → **Test** (`needs: build`), displayed as **Backend CI / Build** and **Backend CI / Test**. Build runs `npm ci` then `npm run build`. Test checks out and installs dependencies on its own runner, runs unit/integration checks with `npm test`, then `npm run test:deployment`, which rebuilds `dist/` locally for artifact regression checks. Build failure skips Test; no build artifact is transferred between jobs.
- Only `runs.yml` sets PR-scoped concurrency with `cancel-in-progress`; child workflows have no concurrency group that could cancel their caller. Caller and children grant only `contents: read`, with no secret inheritance or deploy permissions. Backend and frontend checks can run independently within the same CI run.
- Backend **Database** also depends on Build and runs `npm run test:atlas`. Only its smoke step receives `ATLAS_CI_URI` (mapped to `DATABASE_URI`) and `ATLAS_CI_HOST`, passed explicitly by the caller. Kiet Huynh must provision a separate CI identity with `read` only on `179fc_mms_preview`, independently confirm its Atlas host, and approve runner network access. Missing secrets fail Database while Test/artifact checks remain independent. Fork PRs without secrets fail Database; never use `pull_request_target` to expose secrets. [Smoke setup and evidence policy](tests/backend/README.md#atlas-ci-smoke).
- The workflow is CI-only: It contains no GitHub Pages action, Pages permission, `github-pages` environment, artifact upload, deployment job, or `VITE_BASE_PATH` assumption. It does not modify GitHub Pages site, custom-domain, or repository settings outside this codebase.

### Vercel Services and CI configuration

- `vercel.json` configures the repository as a Vercel Services deployment (a Vercel Beta capability) with independent `frontend` Vite and `backend` NestJS services. The public `/api/(.*)` rewrite is evaluated before the frontend catch-all and forwards the original path. With `VERCEL=1`, Nest owns the `api` prefix and exports its initialized HTTP handler; public health routes are `/api/health` and `/api/health/ready`, while local routes retain `/health` and `/health/ready`. The frontend service rewrites deep links to `index.html` for SPA refreshes.
- Backend dùng `entrypoint: "vercel.mjs"` và `outputDirectory: "."`. Entrypoint ESM chỉ nhập `src/main.ts`; Vercel compile source graph với decorator metadata hiện hành, phát handler `backend/vercel.mjs` và giữ layout dependencies theo repository. `nest build` và flow chạy Nest local vẫn như trước. Tự dò `dist/` trước đây làm `main.js` nằm tại root function trong khi dependencies nằm ở `backend/node_modules/`, gây `MODULE_NOT_FOUND: @nestjs/common`; giữ layout giải quyết lỗi đó nhưng CJS handler vẫn không tương thích khi runtime từ chối `require(ESM)`. Entrypoint `.mjs` dùng ESM import cho NestJS 12 mà không cần đổi runtime settings hay bật flag experimental. Cách chọn output được đối chiếu với [Vercel backend builder](https://github.com/vercel/vercel/blob/main/packages/backends/src/build.ts).
- `npm run test:deployment` tại `backend/` build rồi kiểm tra cả routing/config và artifact bằng builder thật được pin ở devDependencies. Test kiểm tra mọi production dependency resolve bên trong artifact; trên Linux còn khởi động artifact với `--no-require-module` để kiểm tra health payload mà không phụ thuộc vào mặc định `require(ESM)` của Node local. Windows vẫn chạy kiểm tra layout; smoke-test Linux chạy trong WSL hoặc Backend CI vì builder upstream `28.0.0` tạo CJS shim sai separator trên Windows.
- Evidence đầu vào của 179FC-55 là Preview `dpl_CgH2dkwH2KdqoasByxe9qgkJRg62`, SHA `3ed7e26dc8c1dc6d2786ff306a14ed192096e292`: build log ghi `nest build` thành công, deployment Ready nhưng runtime báo thiếu module. Candidate mới chưa được coi là Preview PASS chỉ nhờ test local: QA/CI phải ghi cùng Preview URL và full head SHA, Backend CI/Vercel checks cùng các route `/`, `/help`, `/api/health` trả `200` với health payload hiện hành.
- Retest Preview `dpl_D5CgF5KuKZktwXVH7Mtx7mZi6PDR` tại SHA `84ef59f3ff799dd0496d643a9a0574c43d0b4a86` có checks xanh nhưng `/api/health` trả `500`: runtime `ERR_REQUIRE_ESM` tại `backend/src/app.config.cjs` khi nạp `@nestjs/common`. Đây là finding được entrypoint ESM và regression loader mode mới xử lý; Preview của candidate mới vẫn phải qua QA/CI cùng SHA.
- No service binding is configured: the frontend currently uses browser-local mocks and contains no runtime request to the backend. Browser traffic must continue through the public `/api` route; a binding may be added only when a service-to-service caller exists.
- `.github/workflows/backend-ci.yml` is invoked by `runs.yml`; both Build and Test install from `backend/package-lock.json`. Build runs the Nest build; Test requires Build success and runs `npm test` plus `npm run test:deployment`. It contains no deployment token, secret, or production environment variable.
- Both service `engines.node` values and all pull-request workflow Node versions are pinned to `26.x`/`26`, preventing Vercel from automatically moving a deployment to a new Node major. The Vercel builder's `Unknown env config "cache-dir"` warning has no source in this repository (`.npmrc`, project environment variables, and Build/Install Commands are absent), so no speculative repository workaround is applied.
- GitHub Pages deployment has been removed in Stage 2; `.github/workflows/frontend-ci.yml` retains frontend CI. `vercel.json` remains the implemented Vercel Services deployment configuration. This code change does not remove a GitHub Pages site, custom domain, or repository setting outside the codebase.
- Before operational use, Kiet Huynh must confirm Vercel service names, public/internal paths, the `/api` prefix decision, any future bindings, production data/secrets readiness, and the release strategy. The committed configuration does not itself prove a Vercel deployment or establish authentication/data readiness.
- Packaging fix không cung cấp MongoDB hay cấu hình production. Preview health cô lập dùng `DATABASE_ENABLED=false`; production vẫn cần cấu hình database hợp lệ theo quy trình hiện hành. Khi rollback, quay lại deployment đã được xác minh; gỡ thuộc tính output sẽ tái mở lỗi layout, còn bỏ entrypoint ESM có thể tái mở `ERR_REQUIRE_ESM`, nên không tiếp tục cutover 179FC-53 nếu smoke-test chưa PASS. Việc bỏ GitHub Pages vẫn thuộc PR riêng.

- Backend

   ~~~powershell
   cd backend
   npm ci
   npm run build
   npm run test:ci
   ~~~

### Run

- Frontend

   ~~~powershell
   npm run dev -- --host 127.0.0.1 --port 5173
   ~~~
   Open: `http://127.0.0.1:5173/`

- Backend

   ~~~powershell
   npm run start:dev
   ~~~

### Test

- Frontend

   ~~~powershell
   npm run preview -- --host 127.0.0.1 --port 4173
   ~~~
   Open: `http://127.0.0.1:4173/`

   The CI workflow also runs `npm test` and `npm run test:browser` after Build succeeds.

- Backend

   From `backend/`, run `npm test` for isolated Node/`ts-node` unit and Nest integration checks, or `npm run test:ci` to build then run both. These scripts set `DATABASE_ENABLED=false`, use temporary loopback listeners and close all app handles. The offline Atlas regression mocks the driver and checks the real bootstrap/readiness lifecycle without cloud access. Separately, [QA local correctness checks](tests/database/README.md) run Python checks plus `npm run test:database` against disposable loopback MongoDB. CI runs `npm run test:atlas` with a dedicated Atlas credential; its success confirms connectivity/readiness only. Every failing command exits nonzero.

   To manually inspect a running API, `Invoke-WebRequest http://127.0.0.1:3000/health -UseBasicParsing` returns status `200` and JSON `{"service":"179fc-mms-backend","status":"ok"}`.

### Local development

- Use Node.js 26.x for the React JavaScript client and NestJS API. Both service `package.json` files and pull-request workflows pin this major so Vercel cannot silently move a build to a later major; Vercel continues to provide minor and security patch updates within 26.x. Reopen the terminal after upgrading Node.js so that `node --version` reports the 26.x release.
- The frontend development server uses port `5173`, the backend uses port `3000`. Make sure both ports are available before starting the services.
- The chatbot service is intentionally not runnable yet, its delivery plan is in `chatbot/README.md`.

### Documentation rule

- Update the `README.md` in the affected top-level component directory whenever its code, configuration, flow, or architecture changes.
- Update this root README whenever a change affects repository-wide architecture, shared workflows, technology choices, or operations.

### Test placement rule

- Place all test source exclusively under `tests/`.
- Use `tests/frontend/` for frontend tests, `tests/backend/` for backend tests, `tests/chatbot/` for chatbot tests, and `tests/database/` for database tests.
- Do not place test source files in application directories.

## Current Status

| Workstream | Planning | Foundation | Feature Development | Test Coverage | Current Result |
| --- | --- | --- | --- | --- | --- |
| Frontend | Complete | Complete | In progress | Initial coverage | Responsive guest-capable React portal with mock sign-in for protected Employees/Organization, dashboard, member directory/profile, interactive organization chart, posts, settings, help, and 179 Assist |
| Backend | Complete | MongoDB schemas and synthetic seed | JWT sign-in/current-account and four-role RBAC implemented | Node HTTP/JWT/policy matrix, real local MongoDB and Python schema/seed checks | Global default-deny, explicit public routes, role/ownership policies and safe 401/403; frontend remains on mocks |
| Chatbot | Complete | Not started | Not started | Planned | FastAPI delivery plan |
| Designs | Complete | Not started | Not started | Not started | Asset and handoff plan |
| Scripts | Complete | Local seed and mock importer complete | In progress | Separate Python unittest suites under tests/database | Guarded synthetic seed/importer with shared domain ownership, indexes and validation |
| Tests | Complete | In progress | In progress | Initial coverage | Centralized Node logic checks and Playwright Organization/profile interaction coverage |

## Next Actions

| Order | Workstream | Planned Action | Expected Outcome |
| --- | --- | --- | --- |
| 1 | Product and security | Define member data, authentication, roles, permissions, and chatbot access boundaries. | A shared domain and authorization baseline for all services. |
| 2 | Backend | Implement versioned member, role, and organization administration modules with persistence and API documentation. | Secure member-management API endpoints. |
| 3 | Designs | Produce approved responsive flows for sign-in, member directory, member profile, administration, and assistant interactions. | Implementation-ready design handoff. |
| 4 | Frontend | Remove the temporary demo sign-in bypass, then connect the portal to backend/database authentication and member APIs; add the approved profile and administration designs and connect the mock post workflows. | Usable member-management web experience with real access control and live data. |
| 5 | Tests and CI | Add component test runners, smoke tests, member-flow coverage, API contracts, and CI reporting under `tests/`. | Repeatable quality checks with centralized test source. |
| 6 | Chatbot | Create the FastAPI service, integrate it with authenticated backend APIs, and add guardrails, audit logging, and observability. | Secure virtual-assistant capability. |

## Shared Settings preferences

Settings now shares saved club name, language, notification preferences, compact navigation, canonical account/profile data, and display-time formatting across the portal. Persistence remains a browser-local mock; writes must succeed before consumers change. Dirty drafts and cross-tab conflicts are guarded. Notification delivery and security services are unavailable, but their Settings UI is interactive and explicitly does not claim a remote action completed. Existing offset-free event/post timestamps are interpreted as Ho Chi Minh City wall-clock time; date-only fields and publication schedules are preserved. See [implemented behavior and boundaries](frontend/README.md#settings-implementation--179mms-6).

Run `npm test`, `npm run test:browser` and `npm run build` from `frontend/`. The browser suite includes Help, Settings and Organization, using synthetic local data; it does not verify backend services.
