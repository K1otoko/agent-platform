# Web Console Browser E2E

`scripts/web-e2e/run.mjs` drives the production build of the two independent
surfaces with a real browser:

- `/` — chat (conversation only)
- `/admin` — Owner Console (governance console only)

It verifies the shared login session, the absence of any chat ↔ admin link or
navigation, real SSE chat turns, the inline approval card, real admin data
(overview, approvals, memory CRUD, audit, bots, read-only settings), command
palettes, keyboard shortcuts, dark theme, login failure / 401 handling, and
390px mobile layout.

## Prerequisites

- A running Web build and its local stack (`memory-service`, `main-agent`,
  `orchestrator`, Web) or a deployed environment for read-only smoke.
- The admin password supplied through the environment (never printed).
- Playwright is already a dependency of `mcp-server`. If neither Playwright's
  Chromium nor a local Edge/Chrome/Chromium is installed:

  ```bash
  pnpm --filter mcp-server exec playwright install chromium
  ```

## Modes

| Mode | Writes | Use |
| --- | --- | --- |
| `smoke` (default) | No | Safe against a deployed environment such as `https://xpeach.top` |
| `full` | Yes: chats, approvals, memory, audit, bots, projects | Local loopback stack only |

`full` refuses to run against a non-loopback URL unless
`WEB_E2E_ALLOW_REMOTE_WRITES=1` is explicitly set. Point it at a disposable
database, never at production.

The local full run expects the mock main provider (it sends "记住：…" and
"请提交一个测试表单…" to exercise real `memory_write` and `request_approval`
tools). It also assumes approval execution is NOT required: the interactive
approval path tested here is reject and modal cancel, because local stacks do
not run the execution-host MCP. Approve → verify → consume is covered by
`tests/approval-mcp.test.ts`.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `WEB_E2E_MODE` | `smoke` | `smoke` or `full` |
| `WEB_E2E_BASE_URL` | `http://127.0.0.1:5175` | Web origin to test |
| `WEB_E2E_USER` | `owner` | Login account |
| `WEB_E2E_PASSWORD` | — | Admin password (alternative: `ADMIN_PASSWORD` or `WEB_E2E_PASSWORD_FILE`) |
| `WEB_E2E_PASSWORD_FILE` | — | File whose first non-empty line is the password (optionally `ADMIN_PASSWORD=…`) |
| `WEB_E2E_BROWSER` | auto | Browser executable; auto-detects Playwright Chromium then Edge/Chrome |
| `WEB_E2E_ARTIFACTS` | `<repo>/.tmp/web-e2e` | Screenshot / audit-export directory |
| `WEB_E2E_HEADED` | — | `1` shows the browser |
| `WEB_E2E_DEBUG` | — | `1` prints failure stack traces |

## Run

```bash
# read-only smoke against any environment
WEB_E2E_BASE_URL=https://xpeach.top WEB_E2E_PASSWORD_FILE=/secure/path/admin-password.txt pnpm e2e:web

# full mutating run against a disposable local stack
WEB_E2E_MODE=full WEB_E2E_PASSWORD=... pnpm e2e:web
```

Artifacts (numbered screenshots, failure screenshots, `audit-export.json`) are
written under `WEB_E2E_ARTIFACTS`, git-ignored via `.tmp/`.

The script exits non-zero if any step fails, prints a per-step PASS/FAIL line,
and asserts there are no unexpected browser console or page errors.
