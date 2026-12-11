# W2-01 · Web AI Workspace baseline

Tracking: [W2 roadmap](https://github.com/Pickle-Pee/smm_ai_helper_web/issues/32) · [SaaS epic](https://github.com/Pickle-Pee/smm_ai_helper/issues/158) · [AI Workspace](https://github.com/Pickle-Pee/smm_ai_helper/issues/164).

## Verified GitHub refs

| Repository | Ref | SHA | Alembic head |
| --- | --- | --- | --- |
| Backend | `master` | `e0c53772a1aa9e68c234896571c968c7b79ef671` | `20261122_0021` |
| Backend | `sale-ready` | `cb046ff73fa4f646bd00db93c9aee55990e9c233` | `20261122_0020` |
| Backend | `integration/web-auth-link` | `ac2c2477c2a6c0bca6386b20b38629f53eadfd1b` | `20261130_0028` |
| Frontend | `main` | `248f6e3d39f160cd958355da94fd45b452cb8363` | — |
| Frontend | `codex/w0-auth-link-form-safety` | `1ba616d9f35a27881b1d9d3c947f86a287d50b71` | — |

Refs checked on 2026-12-08. Alembic heads are from source; no database was queried. Backend [W0 #258](https://github.com/Pickle-Pee/smm_ai_helper/pull/258) remains open, with AUTH/LINK source PRs [#241–#251](https://github.com/Pickle-Pee/smm_ai_helper/pulls?q=is%3Apr+AUTH+LINK). Frontend W0 review is [#31](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/31) over open PRs #22–#30. Stack frontend W2 on #31.

The current `sale-ready` is not an ancestor of backend W0. W0 was reviewed over `0c17ade3`; sale-ready added #261 (ambiguous provider response fencing), #262 (legacy onboarding guard), #263 (Positioning replay) and #264 (draft and reply format fixes). Resolve this in W0 before using it as the backend acceptance baseline. The active shared AI reliability draft [#259](https://github.com/Pickle-Pee/smm_ai_helper/pull/259) is at `2613466751ece67ca35746580580012dbfa4d8f7` and needs independent review before adoption.

## Foundation inventory

| Layer | State at W0 |
| --- | --- |
| B1 identity | Implemented. Internal owner and external identities, including nullable Telegram identity. |
| B2 session | Implemented. HTTP-only browser session, same-origin writes and CSRF. Email/login/link additions are in W0. |
| B3 organizations | Implemented. Active membership and personal organization. |
| B4 projects and brands | Implemented. Project/brand reads and writes plus controlled import. Existing project permissions expose `can_submit`. |
| F1 API adapter | Fixture and typed same-origin HTTP clients exist. Workspace transport selection is fixture-only. |
| F2 Workspace | Fixture-only. Controller reads threads and calls `RequestCoordinator` for admission, clarification, polling and reconciliation. |
| F3 project context | Fixture-only in preview. Cabinet project and brand screens already use authenticated HTTP through the cabinet client. |
| F4 cabinet | Auth, org, project and brand HTTP are connected. `/workspace` renders a placeholder in cabinet mode; the edge does not forward Workspace routes. |
| W0 Telegram history | Separate authenticated archive read routes, including saved results and discussions. They preserve original Telegram ownership and do not implement Web threads or start AI work. |
| Core persistence | Implemented for existing channels. PostgreSQL conversations, execution claims, graph jobs and accepted artifacts. Redis wakeups have PostgreSQL recovery scans. No Web thread/message/snapshot projection in W0. |

## Workspace contract inventory

All paths below are under `/v2`. The OpenAPI Workspace operations are proposed. None are mounted by W0. `Fixture-only` means the shipped preview exercises the operation. Explicit HTTP methods in the client are unconnected to the cabinet.

| Path | Method, DTO and behavior | Client state |
| --- | --- | --- |
| `/projects/{project_id}/threads` | GET `ThreadList`, viewer, keyset `updated_at` and ID. POST `ThreadCreate` → `Thread`, editor, CSRF, `Idempotency-Key`; Copilot only in the draft beta. | Fixture-only, HTTP methods present |
| `/threads/{thread_id}` | GET `Thread`, viewer, includes `in_flight` pointer. DELETE → 204, author with edit access or org owner, CSRF; removes the Web projection with retention. PATCH rename and archive are absent from the draft. | GET fixture-only with HTTP method. DELETE contract-only. |
| `/threads/{thread_id}/messages` | GET `ThreadMessagesPage`, viewer, latest page ascending by `seq`, cursor `before_seq` or incremental `after_seq`. POST `SubmitMessageRequest` → execution receipt, editor and author restrictions, CSRF; key and revision govern replay and clarification. | Fixture-only, HTTP methods present |
| `/threads/{thread_id}/requests/{request_key}` | GET `MessageResult`, author-scoped key recovery, no admission. | Fixture-only, HTTP method present |
| `/messages/{message_id}` | GET `MessageResult`, project viewer with author-specific status/next-action projection and no admission. | Fixture-only, HTTP method present |
| `/messages/{message_id}/result` | GET `ResultSnapshot`, project viewer, immutable saved content and viewer-dependent metadata. Receipt expiry does not remove a persisted result. | Fixture-only, HTTP method present |
| `/messages/{message_id}/mentor` | GET author-only history for the saved result, separate from generation of the original result. | Contract fixtures in demo; no live client |
| `/messages/{message_id}/mentor/questions` | POST author-only question with CSRF and a replay key, scoped to an accepted saved result. | Contract fixtures in demo; no live client |
| `/threads/{thread_id}/chat-messages` | POST reserved Web chat operation. Draft is gated by `WEB_CHAT_ENABLED` and excludes images. | Deferred contract-only |
| Image requests and artifact retrieval | No Workspace request/output or authorized artifact route defined in this draft. | Missing |

Legacy `/copilot`, `/chat`, `/tasks` and `/images` remain supported by their current channel. Those are not browser authentication contracts. The earlier unconfirmed Telegram login exchange example is superseded by the confirmed browser session flow.

## Integration constraints

- `ExecutionStore` claims durably before provider work and fences ambiguous outcomes. It also checks Telegram actor-specific lanes and context versions. `GraphRunReader.get` currently authorizes by Telegram identity. Extract an internal owner-based path and a Web admission context while preserving Telegram entry points and regression coverage.
- Preserve server lock and replay semantics. Resolve project and active membership on the server, capture immutable brand version/content at admission, and check revocation before executing or reading scoped content. Project membership alone cannot recover another author's request key or use their Mentor context.
- Keep delivery channel-specific. Read durable Web snapshots by session and project authorization. Persist source channel and stable core IDs, so W3 can project mixed history without converting legacy Telegram IDs or replaying generation. Use a distinct authorized artifact contract for images.
- Use browser reads for refresh and polling, including the `in_flight` pointer. Treat a network failure or missing recovery record as unknown. Compare `RequestCoordinator`'s safeguards against server tests for duplicate queue delivery, lease recovery and ambiguous outcomes before enabling HTTP.
- Keep the cabinet gate closed until matching server operations, edge allowlist and tenant tests exist. No migration, deployment or flag change is part of this audit. Preserve the existing AUTH/LINK and `COPILOT_EXPERIMENTS_ENABLED` release settings. SMTP is outside the Workspace test path.
