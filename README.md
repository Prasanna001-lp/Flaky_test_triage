# Flaky Test Triage Assistant

A Claude Code-powered service that automatically detects flaky tests in CI pipelines, performs deep root-cause analysis on each one, and delivers prioritised fix recommendations to your team via Slack, Jira, or report files.

---

## The Problem

Flaky tests — tests that randomly pass and fail without any code changes — silently destroy CI reliability:

- A **3% flake rate** on a 2,000-test suite forces ~60 CI re-runs per full execution
- Engineering teams lose **10–20% of their CI compute budget** to re-runs
- Engineers spend **2–3 hours per sprint** manually triaging failures that are not real bugs
- Real regressions get hidden in the noise

This tool attacks flakiness systematically: **detect → classify → root-cause → fix → deliver**.

---

## What It Does

```
CI Pipeline Fails
      ↓
Collect Test Logs
      ↓
Detect Which Tests Are Flaky (SQLite rolling window)
      ↓
Pre-classify with Pattern Rules (fast, no AI cost)
      ↓
Claude performs Deep Root-Cause Analysis
      ↓
Generate Specific Fix Recommendations
      ↓
Deliver Report → Slack / Jira / File
```

---

## Key Outputs

| Output | Description | Format |
|---|---|---|
| **RCA Note** | Root-cause category, evidence from logs, confidence level | JSON + Markdown |
| **Fix Card** | Specific code-level fix, effort estimate (S/M/L/XL), expected impact | Markdown |
| **Triage Report** | All flaky tests ranked by severity score | Markdown + JSON |
| **Trend Data** | Flake rate over time per suite | SQLite / CSV |

---

## Root-Cause Categories

Claude classifies every flaky test into one of 8 categories:

| Category | Failure Pattern | Fix Strategy |
|---|---|---|
| `TIMING_ASYNC` | Missing `await`, hard `sleep()`, unhandled promise | Add `await`, replace sleep with condition polling |
| `SHARED_STATE` | Global state not reset, order-dependent failures | `beforeEach` reset, factory pattern |
| `EXTERNAL_DEPENDENCY` | Real API/DB calls, network errors, rate limits | Replace with mock/stub, add retry |
| `RESOURCE_CONTENTION` | Port conflicts, file locks, parallel worker crashes | Dynamic port assignment, `--maxWorkers` cap |
| `DATE_TIME` | Hardcoded timestamps, timezone sensitivity | `jest.useFakeTimers()`, relative assertions |
| `ENVIRONMENT_DRIFT` | Passes locally, fails in CI — env vars, paths | Pin CI image, `.env.test`, cross-platform paths |
| `TEST_ORDERING` | Test depends on prior test's state | Self-contained tests, `beforeEach`/`afterEach` |
| `MEMORY_GC` | GC timing sensitivity, heap pressure | Increase heap, explicit teardown |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js v20 LTS, TypeScript |
| AI | `@anthropic-ai/sdk` — streaming inference |
| Database | `node-sqlite3-wasm` (no native compilation) |
| CI Clients | `axios` |
| Log Parsing | `xml2js` (JUnit XML), custom (Jest JSON) |
| Delivery | `@slack/webhook`, Jira REST API |
| CLI | `commander` |

---

## Project Structure

```
backend/
├── src/
│   ├── cli.ts                 # Entry point — one-shot | daemon | webhook
│   ├── types.ts               # All shared TypeScript interfaces
│   ├── ciConnector.ts         # CI API clients (GitLab, GitHub, Jenkins, CircleCI)
│   ├── logNormaliser.ts       # JUnit XML + Jest JSON → NormalisedTestResult
│   ├── flakinessDetector.ts   # Rolling-window flake-rate analysis + SQLite
│   ├── patternMatcher.ts      # Regex pre-classification before Claude
│   ├── logContextExtractor.ts # Extracts relevant log windows per test
│   ├── promptBuilder.ts       # Assembles system + user prompt per test
│   ├── inference.ts           # Claude SDK streaming wrapper + batch processor
│   ├── mockInference.ts       # Mock RCA responses for testing (no API key)
│   ├── rcaParser.ts           # Parses structured fields from Claude response
│   ├── reportAssembler.ts     # Builds triage report, ranks by severity score
│   ├── trendStore.ts          # SQLite time-series flake-rate persistence
│   └── deliveryAdapters.ts    # Slack, Jira, PR comment, file output
├── prompts/
│   ├── system.md              # Claude output contract (## RCA / ## FIX format)
│   ├── rca_strategy.md        # Category decision guide for Claude
│   └── fix_strategy.md        # Fix recommendation rules for Claude
├── rules/
│   └── patterns.json          # Regex pattern → category mappings with weights
├── flaky-tests.json           # Sample input for test runs
├── .env.example               # All environment variables with descriptions
├── package.json
└── tsconfig.json
```

---

## Prerequisites

- **Node.js v18+** (v20 LTS recommended)
- **Anthropic API key** — get one at [console.anthropic.com](https://console.anthropic.com)
- **GitLab token** (or GitHub/Jenkins/CircleCI token for your CI platform)

---

## Installation

```bash
cd backend
npm install
cp .env.example .env
```

---

## Configuration

Open `.env` and fill in your values:

```env
# Required
ANTHROPIC_API_KEY=sk-ant-...

# CI Platform (pick one)
CI_PLATFORM=gitlab
GITLAB_TOKEN=glpat_xxxxxxxxxxxxxxxxxxxx
GITLAB_PROJECT_ID=12345678
GITLAB_URL=https://gitlab.com

# Model settings
TRIAGE_MODEL=claude-opus-4-5
TRIAGE_MAX_TOKENS=4000
BATCH_CONCURRENCY=3

# Flakiness detection
FLAKE_WINDOW=30          # Rolling history window (runs)
FLAKE_MIN_RATE=0.05      # Min flake rate to flag (5%)
FLAKE_MAX_RATE=0.80      # Max flake rate — above this = real bug

# Storage
DB_PATH=./data/flaky.db
REPORT_OUTPUT_DIR=./reports

# Run mode
RUN_MODE=one-shot        # one-shot | daemon | webhook
DAEMON_INTERVAL_MINUTES=30
WEBHOOK_PORT=4000
```

### Getting Your Tokens

**Anthropic API Key**
1. Go to [console.anthropic.com](https://console.anthropic.com) → API Keys
2. Create a new key and copy it

**GitLab Token**
1. Go to `https://gitlab.com/-/user_settings/personal_access_tokens`
2. Create token with `read_api` scope
3. Find your Project ID on your project home page → below the project name

**GitHub Token** *(if using GitHub Actions)*
1. Go to GitHub → Settings → Developer settings → Personal access tokens
2. Create token with `repo` and `workflow` scopes

---

## Build

```bash
npx tsc
```

Compiles TypeScript from `src/` → `dist/`.

---

## Usage

### One-Shot Analysis

Analyse a flaky test list from a JSON file:

```bash
# With Claude (requires ANTHROPIC_API_KEY)
node dist/cli.js analyse --file flaky-tests.json

# Without delivery
node dist/cli.js analyse --file flaky-tests.json --no-slack --no-jira

# Mock mode — no API key required (great for testing)
node dist/cli.js analyse --file flaky-tests.json --mock --no-slack --no-jira
```

### Daemon Mode

Continuously re-triages flaky tests every N minutes:

```bash
node dist/cli.js daemon
```

### Webhook Mode (Production)

Listens for CI webhook events and triages on every pipeline completion:

```bash
node dist/cli.js webhook
# Server starts on port 4000
# CI posts to: POST http://your-host:4000/webhook/ci-run-complete
```

### Ingest Test Results

Record test results from JUnit XML or Jest JSON into the database:

```bash
node dist/cli.js ingest --file junit-results.xml --run-id my-run-001
node dist/cli.js ingest --file jest-results.json --platform gitlab
```

---

## Input Format

The `analyse` command accepts a JSON array of flaky test records:

```json
[
  {
    "testId": "UserService::createUser::validates-email",
    "testName": "creates user with valid email",
    "suiteName": "UserService",
    "filePath": "src/services/__tests__/userService.test.ts",
    "flakeRate": 0.23,
    "totalRuns": 87,
    "failureCount": 20,
    "trend": "WORSENING",
    "firstSeenAt": "2024-11-01T09:12:00Z",
    "lastFailedAt": "2024-12-18T14:45:00Z",
    "recentLogs": [
      "Timeout - Async callback was not invoked within the 5000ms timeout\nat userService.ts:42",
      "UnhandledPromiseRejection: emailQueue not drained\nat userService.test.ts:58"
    ]
  }
]
```

---

## Sample Output

```
[triage] Analysing 3 flaky tests...
...
[deliver] Reports written:
  reports/triage-2026-03-12T06-20-46-571Z.md
  reports/triage-2026-03-12T06-20-46-571Z.json

[triage] Done — CRITICAL: 1 / Total: 3
```

### Example Triage Report

```
# Flaky Test Triage Report

Total flaky: 3 | CRITICAL: 1
Average flake rate: 26.0% | Delta vs prior: +2.1%

## Priority Queue

| # | Test                          | Category             | Severity | Effort |
|---|-------------------------------|----------------------|----------|--------|
| 1 | deducts correct balance       | RESOURCE_CONTENTION  | CRITICAL | S      |
| 2 | creates user with valid email | TIMING_ASYNC         | HIGH     | M      |
| 3 | returns JWT on valid creds    | EXTERNAL_DEPENDENCY  | HIGH     | M      |

## Fix Recommendations

### deducts correct balance after payment
Category: RESOURCE_CONTENTION | Confidence: HIGH

Evidence:
  "Error: EADDRINUSE: address already in use :::3001"

Fix (effort: S):
  Replace hardcoded port with dynamic assignment:
    import getPort from 'get-port'
    const PORT = await getPort()
    server = app.listen(PORT)

Expected impact: Eliminates all port-conflict flakiness across parallel workers.
```

---

## Optional Delivery Setup

Delivery is optional — reports are always saved to `./reports/` regardless.

### Slack

1. Go to `api.slack.com/apps` → Create app → Incoming Webhooks → Enable
2. Copy the webhook URL
3. Add to `.env`:
```env
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
```

### Jira

1. Go to `id.atlassian.net/manage-profile/security/api-tokens` → Create token
2. Add to `.env`:
```env
JIRA_BASE_URL=https://yourorg.atlassian.net
JIRA_EMAIL=you@yourorg.com
JIRA_API_TOKEN=your-token
JIRA_PROJECT_KEY=QA
```

> Jira tickets are auto-created only for **CRITICAL** severity tests with **HIGH** confidence. CRITICAL + LOW confidence is flagged for human review and skipped.

---

## Flakiness Detection Logic

| Rule | Value |
|---|---|
| Rolling window | Last 30 runs |
| Minimum runs required | 3 |
| Flaky if fail rate between | 5% and 80% |
| Above 80% | Consistently failing — real bug, not flaky |
| Trend WORSENING | Recent 10 runs fail rate > older 10 runs by +10% |
| Trend IMPROVING | Recent 10 runs fail rate < older 10 runs by -10% |

---

## CI Platform Support

| Platform | How It Works | Auth |
|---|---|---|
| **GitLab CI** | Pipeline webhooks + `/projects/{id}/pipelines/{id}/test_report` | `GITLAB_TOKEN` with `read_api` |
| **GitHub Actions** | `workflow_run` trigger + artifact download | `GITHUB_TOKEN` |
| **Jenkins** | Notification Plugin + `/job/{name}/{number}/testReport` | API token + CSRF crumb |
| **CircleCI** | v2 API webhooks + `/project/{slug}/tests` | `CIRCLE_TOKEN` |

---

## Mock Mode

Run the full pipeline without an Anthropic API key — useful for CI testing, demos, and development:

```bash
node dist/cli.js analyse --file flaky-tests.json --mock --no-slack --no-jira
```

Mock mode **auto-activates** when:
- `ANTHROPIC_API_KEY` is not set in `.env`
- Or `--mock` flag is passed explicitly

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm error gyp ERR!` on install | Package uses `node-sqlite3-wasm` — no native compilation needed. Run `npm install` again. |
| `RCA section empty` | Increase `TRIAGE_MAX_TOKENS` to 5000 in `.env` |
| `CATEGORY always UNKNOWN` | Increase log context window — check `rules/patterns.json` is loading correctly |
| `SQLite write errors in CI` | Set `DB_PATH=/tmp/flaky.db` in CI environment |
| `Slack delivery fails silently` | Test webhook: `curl -X POST $SLACK_WEBHOOK_URL -d '{"text":"test"}'` |
| `Jira tickets duplicated` | Deduplication is built-in — checks for existing open tickets with same `testId` |
| High API cost | Set `TRIAGE_MODEL=claude-haiku-4-5-20251001` for large batches |

---

## KPI Targets

| Metric | Target |
|---|---|
| Flaky test rate | < 3% org-wide |
| Mean time to stabilize | < 5 days |
| CI green-run rate | > 92% without re-run |
| RCA accuracy | > 75% rated accurate by engineers |
| Fix implementation rate | > 60% of CRITICAL fixes within 2 sprints |
| Report delivery latency | p95 < 15 min from CI completion |

---

## Rollout Plan

| Phase | Weeks | Goal |
|---|---|---|
| **Pilot** | 1–3 | One team, manual flaky list, review RCA quality |
| **Automate** | 4–6 | CI webhook + Slack delivery |
| **Trust** | 7–10 | Enable Jira auto-tickets, PR comments |
| **Scale** | 11–16 | All teams, dashboards, Prometheus alerts |

---

## License

Internal use only — Anthropic Centre of Excellence · SDLC Productivity
