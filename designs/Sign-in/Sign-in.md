# Sign-in — UX Description

## User goal

Securely access the 179FC member portal with minimal friction.

## Core experience

- The split layout establishes the product value on the left and focuses the sign-in form on the right.
- User enters email and password, then selects **Sign in to 179FC**.
- **Forgot password?** starts account-recovery without leaving the task ambiguous.

## Expected behavior

- Email and password are validated inline with helpful, non-revealing error messages.
- Password input supports show/hide control and password-manager compatibility.
- Loading prevents duplicate submissions.
- Failed authentication does not indicate whether a particular account exists.
- Successful fake authentication sends the user to Dashboard, or their valid intended protected destination. Protocol-relative, backslash-containing, malformed, and encoded external-like return targets are rejected and use Dashboard instead.

## Navigation

Entry point for unauthenticated users; recovery flow returns to sign-in after completion.

## JWT integration handoff — 179FC-15

WEB-16 implementation update: The backend now adds `refreshToken`, `refreshExpiresIn` and `sessionId` to sign-in, with JSON refresh/logout and account-owned session revoke endpoints. The historical WEB-15 proposal below describes the original boundary; use [the implemented lifecycle contract](../../backend/README.md#refresh-token-lifecycle-web-16) for current integration. The demo form/session and this page's visuals stay unchanged. Future clients must serialize refresh, continue the current task on success, require sign-in on `401`, and distinguish network/service errors for deliberate retry. Lost refresh responses may require sign-in because replay revokes the family. Confirm server logout before claiming revocation. Access JWTs already issued survive until their short expiry; clearing the demo session is not evidence of server logout.

This section specifies the proposed backend boundary and observable states for Developer. It does not change the current demo form, its PNG, or its session behavior. UI integration, OAuth, recovery, refresh/logout (179FC-16), and role authorization (179FC-17) remain separate work. No editable Figma source was supplied or changed.

### Repository evidence

- `frontend/src/features/auth/components/SignInForm.jsx` currently collects `email` and `password`; its email input does not accept a username. `authStore.jsx` ignores credentials and creates a fixed demo session. Supporting usernames in the real UI requires a future integration change.
- `scripts/database/database_seed.py` defines account `id`, `memberId`, and `role`, with unique account/member IDs. Roles are `club_admin` and `member`; member job titles and MongoDB `_id` are separate values. Existing seeded accounts have no login identifier or password hash and must not become usable with a default password.
- `backend/src/app.config.ts` already rejects unknown DTO properties. `backend/src/main.ts` adds `/api` only on Vercel. No authentication controller, service, or JWT dependency exists at the reviewed base.

### Proposed API boundary

Local paths below gain `/api` on Vercel. Developer must document the implemented names, DTO limits, credential normalization, hash format, JWT configuration and test commands in `backend/README.md` before handing off.

| Operation | Request | Successful response |
| --- | --- | --- |
| `POST /v1/auth/sign-in` | JSON object with string `identifier` (email or username) and string `password`. Both required. Reject blank identifiers, empty passwords, wrong types, nulls and unknown properties. | `200` with `accessToken`, `tokenType: "Bearer"`, positive `expiresIn` in seconds. No refresh token or member profile. |
| `GET /v1/auth/me` | `Authorization: Bearer <access-token>`; no account ID supplied by the client. | `200` with exactly `id`, `role`, `memberId`, obtained from the account identified by the verified subject. |

JWT `sub` is the stable account `id`; `role` is the account enum, not a display title. Tokens have an enforced expiry. Verification must reject invalid signatures, unexpected algorithms, malformed/missing required claims and expired tokens. Current-account must look up the account again; a missing account is an unauthenticated outcome. Roles in this ticket identify the account only; protected business operations require 179FC-17.

Developer must extend the account credential lookup and synthetic local test setup explicitly. Define deterministic email/username normalization and unique lookup indexes; prevent ambiguous matches across the two identifier types. Preserve password bytes, including leading/trailing whitespace; never trim or lowercase passwords. Accounts without a usable hash fail with the same public outcome as a wrong password. Do not rewrite existing members or derive credentials from their profile fields. Hash implementation and schema changes belong to Developer.

### Observable outcomes

Proposed error JSON uses `statusCode`, stable `code`, and safe `message`; `400` may additionally expose `fieldErrors` keyed by `identifier` or `password`, containing messages only. Never echo submitted values or raw validation/driver errors. Developer may retain the backend's common envelope if these distinctions and privacy guarantees remain explicit in the final README and tests.

| Condition | HTTP / code | Message and integration behavior |
| --- | --- | --- |
| Request pending | No response yet | Future client announces “Signing in…” and prevents duplicate submission. No session is established yet. |
| Invalid payload | `400` / `VALIDATION_ERROR` | “Check your sign-in details.” Field messages identify missing/invalid input without account lookup information. |
| Unknown email/username, wrong password, or unusable/missing hash | `401` / `INVALID_CREDENTIALS` | “Email or username, or password is incorrect.” Same status, code, message and response shape for every case; avoid an account-existence timing shortcut. |
| Successful sign-in | `200` | Only a server-issued access token establishes authentication. A future client resolves `/v1/auth/me` before showing account-specific UI; no fallback to the fixed demo administrator. |
| Missing/malformed Bearer header, invalid/expired token, or missing current account | `401` / `UNAUTHENTICATED` | “Please sign in to continue.” No token-validation details or account-existence distinction. Future client exits authenticated state; no automatic refresh in this ticket. |
| MongoDB/authentication service unavailable | `503` / `AUTH_UNAVAILABLE` | “Sign-in is temporarily unavailable. Try again.” No credential-error claim or successful session; retry must be deliberate. |
| Unexpected server error | `500` / `INTERNAL_ERROR` | Generic failure with a retry action in future integration. No stack, query, hash, token or secret in the response. |

All auth responses use `Cache-Control: no-store`. Neither endpoint returns password/hash, signing secret, MongoDB metadata, or an account document serialized wholesale. Do not log request credentials, Authorization headers, issued tokens or database documents. Missing/invalid JWT configuration fails safely before issuing tokens; secret values stay out of examples and diagnostics.

### Future client states and accessibility

These requirements guide later UI integration; they are not a UI delivery in 179FC-15. Keep the existing visual language and split layout. Label a future identifier field “Email or username”, use `type="text"` and `autocomplete="username"`, and retain `autocomplete="current-password"` for the password. Allow paste and password-manager input. Do not apply email-only validation to usernames.

Use visible field labels, `aria-invalid` and associated error text for payload errors, a form-level announced message for rejected credentials, and `aria-busy`/status text while pending. Focus the first invalid field after validation; keep generic authentication errors at form level. Re-enable submission after failure, retain the identifier for correction, and never persist password values or include them in URLs. Announce successful current-account resolution before navigating to the existing validated internal return target or Dashboard.

There is no successful empty current-account state: `{}`/`null` must not count as authenticated. A missing member profile is not permission to invent a member link or fabricate an administrator. Network/timeout failures expose a recoverable error without claiming the password was wrong. Narrow layouts must keep labels, error messages and submit reachable without horizontal overflow; keyboard users must be able to correct and resubmit. No viewport or assistive-technology verification is claimed for these future changes.

### Acceptance evidence required from implementation

- Synthetic local accounts authenticate through both email and username; verify normalization, ambiguous identifiers and passwords with whitespace. Existing credential-free seed records remain unable to sign in.
- Compare the status and full public error body for nonexistent accounts, wrong passwords and absent/invalid hashes. Verify safe handling of blank, oversized, wrong-type, null and extra-property payloads using documented bounds.
- Verify signed token subject, account role and expiry, successful current-account projection, invalid signature/algorithm/claims, expiry, missing/malformed headers and a deleted subject account. Verify error responses and captured logs do not contain credentials, tokens, hashes or secrets.
- Verify unavailable database/configuration behavior and `no-store` headers. Keep unit/HTTP/synthetic fixtures in `tests/backend/`; run schema/regression checks in `tests/database/` against a disposable local database where applicable.
- QA and CI evidence must name the same full PR head SHA. Database CI acceptance requires 179FC-22's read-only Atlas smoke job to succeed with no error in its log; the existing ephemeral MongoDB job is not that evidence. Local schema/authentication QA remains separate. Missing/skipped/pending checks are not PASS.

This handoff was checked against repository source only. API behavior, local database integration, JWT security cases, CI and frontend states remain unverified until implemented and tested.
