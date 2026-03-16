# Flaky Test Triage Assistant — Specification

## Overview

A Claude Code-powered service that continuously monitors CI pipeline logs, detects non-deterministic test failures, performs deep root-cause analysis (RCA) on each flaky test, and surfaces prioritised fix recommendations to QA engineers and SREs.

**Domain:** SDLC Productivity
**Personas:** QA Engineer, Site Reliability Engineer (SRE)
**Maturity:** Scale — production deployment, org-wide adoption, dashboards active
**Effort:** Medium (~4 engineer-weeks to scale-grade production)
**Claude Interface:** Claude Code SDK — Node.js streaming inference

---

## Problem Statement

A flaky test produces both passing and failing results for the same code under the same conditions. At scale:
- A 3% flake rate on a 2,000-test suite means ~60 CI re-runs per full suite execution
- Engineering teams lose 10–20% of their CI budget to flaky test re-runs
- A 5% flake rate across a monorepo can consume >1,000 compute-hours/week
- Engineers spend 2–3 hours per sprint manually triaging non-regression failures

---

## Inputs & Outputs

### Key Inputs
- CI run logs
- Flaky test list (JSON)
- Historical failure rates (SQLite/PostgreSQL)
- Test source files (optional)

### Key Outputs

| Output | Scope | Format |
|---|---|---|
| RCA Note | Per test | JSON + Markdown |
| Fix Recommendation Card | Per test | Markdown |
| Triage Report | Per run / daily | Markdown + JSON |
| Trend Dashboard Data | Continuous | JSON / CSV |

---

## Root-Cause Taxonomy

Claude classifies each flaky test into one of 8 categories:

| Category | Failure Pattern | Fix Strategy |
|---|---|---|
| `TIMING_ASYNC` | Missing await, hard sleep() instead of polling, race condition with background worker | Add proper `await`/`waitFor`, replace sleep with retry-until-condition |
| `SHARED_STATE` | Global/module-level state not restored, order-dependent failures | `beforeEach` reset, factory pattern instead of singletons, randomize order |
| `EXTERNAL_DEPENDENCY` | Real API/DB/filesystem calls, network latency, rate limits | Replace with mock/stub, contract tests, retry with exponential backoff |
| `RESOURCE_CONTENTION` | Port conflicts, file lock contention, CPU starvation under parallel execution | Dynamic port assignment, file lock guards, set `--maxWorkers` |
| `DATE_TIME` | Hardcoded timestamps, wall-clock assertions, timezone sensitivity | Mock `Date.now()`, relative time assertions, freeze time with test-scoped clock |
| `ENVIRONMENT_DRIFT` | Passes locally, fails in CI due to OS/env var/path/locale differences | Pin CI image versions, `.env.test` file, cross-platform path helpers |
| `TEST_ORDERING` | Assumes prior test ran and created necessary state | Self-contained tests, `beforeEach`/`afterEach` resource lifecycle |
| `MEMORY_GC` | GC timing sensitivity, memory pressure, non-deterministic finalizers | Increase heap size, explicit teardown, avoid relying on GC for cleanup |

---

## Architecture

### Seven-Stage Analysis Pipeline

| Stage | Description |
|---|---|
| 1. CI Log Ingestion | Polls CI API or receives webhooks. Downloads raw logs and JUnit XML/JSON. Normalises into a unified `RunRecord`. |
| 2. Flakiness Detection | Compares failures against rolling 30-run history. Marks test flaky if fail rate is between 5% and 80%. Computes flake rate, streak, trend. |
| 3. Log Context Extraction | Extracts 50 lines before/after failure assertion, full stack trace, timeout/retry warnings, CI environment metadata. |
| 4. Pattern Pre-Matching | Fast regex-based matcher maps known error signatures to root-cause categories. Provides candidate hint to Claude prompt. |
| 5. Claude RCA Generation | Calls Claude SDK with log context, pattern hint, test source (optional), and historical data. Returns category, evidence, fix, confidence, effort. |
| 6. Report Assembly | Merges per-test RCAs. Ranks by `severityScore = flakeRate × blastRadius × criticality`. Formats as Markdown + JSON. |
| 7. Delivery & Tracking | Pushes to Slack, Jira (CRITICAL items), PR comments, and trend database. |

### Component Map

| Component | Responsibility | Technology | Layer |
|---|---|---|---|
| CLI / Service Entry | Mode switcher: one-shot, daemon, webhook | `commander` | Entry |
| CI Connector | GitHub, GitLab, Jenkins, CircleCI API clients | `axios` | Ingestion |
| Log Normaliser | Raw log + JUnit XML → `RunRecord` | `xml2js` / custom | Ingestion |
| Flakiness Detector | Rolling window analysis, flake-rate computation | Custom + SQLite | Detection |
| Pattern Matcher | Fast rule-based pre-classification | Regex rules engine | Analysis |
| Log Context Extractor | Extracts relevant log windows per test | Custom | Analysis |
| Prompt Builder | Assembles RCA + Fix prompt per test | Handlebars | Prompt |
| Claude SDK Wrapper | Streaming inference, batch RCA, token budgets | `@anthropic-ai/sdk` | Inference |
| RCA Parser | Extracts structured fields from Claude response | Regex + `zod` | Output |
| Report Assembler | Builds triage report, ranks tests, delta calc | Custom | Output |
| Delivery Adapters | Slack, Jira, PR comment, file output | Webhook + REST | Delivery |
| Trend Store | Time-series flake-rate storage and queries | SQLite / Postgres | Persistence |

---

## Prerequisites

### Credentials

| Credential | Usage |
|---|---|
| `ANTHROPIC_API_KEY` | Required. Claude SDK authentication. |
| CI API tokens | GitHub: `GITHUB_TOKEN` (repo scope). GitLab: personal access token with `read_api`. Jenkins: API token + CSRF crumb. |
| `SLACK_WEBHOOK_URL` | Optional. Incoming webhook for triage report delivery. |
| Jira credentials | Optional. `JIRA_BASE_URL` + `JIRA_EMAIL` + `JIRA_API_TOKEN` for auto ticket creation. |
| GitHub token (opt.) | `pull-requests:write` for PR comment delivery mode. |

### Runtime Requirements

| Dependency | Notes |
|---|---|
| Node.js v18+ | v20 LTS recommended |
| SQLite 3 | Bundled via `better-sqlite3`; no separate install needed |
| CI network access | Service must reach CI API endpoints from its host |
| Test result format | CI pipeline must produce JUnit XML or JSON (Jest, pytest, JUnit 5, Mocha all supported) |
| Git access (opt.) | Required for source-enriched RCA |

---

## Project Setup

### Install Dependencies

```bash
mkdir flaky-triage && cd flaky-triage
npm init -y

npm install @anthropic-ai/sdk commander dotenv axios
npm install better-sqlite3 xml2js handlebars zod
npm install @slack/webhook jira.js

npm install -D typescript @types/node @types/better-sqlite3 ts-node
npx tsc --init
```

### Project Structure

```
flaky-triage/
  src/
    cli.ts                  # Entry: one-shot | daemon | webhook
    ciConnector.ts          # CI API clients
    logNormaliser.ts        # Raw log + JUnit XML -> RunRecord
    flakinessDetector.ts    # Rolling-window flake-rate analysis + SQLite
    patternMatcher.ts       # Rule-based pre-classification
    logContextExtractor.ts  # Extracts relevant log windows per test
    promptBuilder.ts        # Assembles RCA prompt per test
    inference.ts            # Claude SDK streaming wrapper
    rcaParser.ts            # Extracts structured fields from Claude output
    reportAssembler.ts      # Builds triage report, ranks, delta
    trendStore.ts           # SQLite time-series persistence
    deliveryAdapters.ts     # Slack, Jira, PR comment, file output
    types.ts                # Shared TypeScript interfaces
  prompts/
    system.md               # Master system prompt
    rca_strategy.md         # Root-cause analysis rules
    fix_strategy.md         # Fix recommendation rules
  rules/
    patterns.json           # Rule-based pattern -> category mapping
  .env.example
  tsconfig.json
```

### Environment Variables (.env.example)

```env
# Required
ANTHROPIC_API_KEY=sk-ant-...

# Model config
TRIAGE_MODEL=claude-opus-4-5
TRIAGE_MAX_TOKENS=4000
BATCH_CONCURRENCY=3

# Flakiness detection thresholds
FLAKE_WINDOW=30
FLAKE_MIN_RATE=0.05
FLAKE_MAX_RATE=0.80

# CI connector
CI_PLATFORM=github        # github | gitlab | jenkins | circleci
GITHUB_TOKEN=ghp_...
GITHUB_REPO=org/repo

# Delivery
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
JIRA_BASE_URL=https://yourorg.atlassian.net
JIRA_EMAIL=ci-bot@yourorg.com
JIRA_API_TOKEN=...
JIRA_PROJECT_KEY=QA

# Storage
DB_PATH=./data/flaky.db
REPORT_OUTPUT_DIR=./reports

# Run mode
RUN_MODE=one-shot         # one-shot | daemon | webhook
DAEMON_INTERVAL_MINUTES=30
WEBHOOK_PORT=4000
```

---

## Core TypeScript Interfaces

```typescript
type RootCauseCategory =
  | 'TIMING_ASYNC' | 'SHARED_STATE'
  | 'EXTERNAL_DEPENDENCY' | 'RESOURCE_CONTENTION'
  | 'DATE_TIME' | 'ENVIRONMENT_DRIFT'
  | 'TEST_ORDERING' | 'MEMORY_GC' | 'UNKNOWN';

type SeverityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
type FixEffort = 'S' | 'M' | 'L' | 'XL';

interface FlakyRecord {
  testId: string;
  testName: string;
  suiteName: string;
  filePath?: string;
  flakeRate: number;         // 0.0 - 1.0
  totalRuns: number;
  failureCount: number;
  trend: 'WORSENING' | 'STABLE' | 'IMPROVING';
  firstSeenAt: string;
  lastFailedAt: string;
  recentLogs: string[];      // Last 3 failure log windows
}

interface RCAResult {
  testId: string;
  category: RootCauseCategory;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  evidence: string;
  triggerConditions: string[];
  fixRecommendation: string;
  fixEffort: FixEffort;
  expectedImpact: string;
  severity: SeverityLevel;
  severityScore: number;
}

interface TriageReport {
  generatedAt: string;
  totalFlakyTests: number;
  criticalCount: number;
  flakeRateDelta: number;
  items: Array<{ record: FlakyRecord; rca: RCAResult }>;
  summaryMarkdown: string;
}
```

---

## System Prompt Contract (prompts/system.md)

Claude must produce exactly this structure per test:

```
## RCA
CATEGORY: <one of 9 categories>
CONFIDENCE: <HIGH | MEDIUM | LOW>
EVIDENCE:
  <verbatim quote from log — never paraphrase>
TRIGGER_CONDITIONS:
  - <condition 1>
  - <condition 2 if applicable>

## FIX
EFFORT: <S | M | L | XL>
SEVERITY: <CRITICAL | HIGH | MEDIUM | LOW>
SEVERITY_SCORE: <float 0-100>
RECOMMENDATION:
  <3-10 lines, specific file + line pattern + replacement>
EXPECTED_IMPACT: <what stabilisation this fix achieves>
```

**Strict rules:**
- Evidence must quote text that appears verbatim in the log context
- Recommendation must name the specific file/function to change
- If pre-classification hint contradicts log evidence, override it and explain why
- For `EXTERNAL_DEPENDENCY`: confirm whether a mock exists; if not, specify which mock library

---

## Flakiness Detection Logic

- **Window size:** last 30 runs (configurable via `FLAKE_WINDOW`)
- **Flaky threshold:** `FLAKE_MIN_RATE (5%) ≤ flakeRate ≤ FLAKE_MAX_RATE (80%)`
- **Minimum runs:** test must have ≥ 3 recorded runs to be evaluated
- **Trend computation:** compare failure rate in last 10 runs vs prior 10 runs
  - `rate > old + 0.1` → `WORSENING`
  - `rate < old - 0.1` → `IMPROVING`
  - otherwise → `STABLE`

---

## Severity Scoring

```
severityScore = flakeRate × blastRadius × criticality
```

Triage report ranks tests descending by `severityScore`. CRITICAL items trigger Jira auto-ticket creation.

---

## CI Platform Integration

| Platform | Log Access | Auth |
|---|---|---|
| GitHub Actions | `workflow_run` trigger + `actions/download-artifact` | `GITHUB_TOKEN` (built-in) |
| GitLab CI | Pipeline webhook + `/projects/{id}/jobs/{job_id}/trace` | Personal access token with `read_api` |
| Jenkins | Jenkins Notification Plugin + `/job/{name}/{number}/consoleText` | API token + CSRF crumb |
| CircleCI | v2 API webhooks + `/project/{slug}/{pipeline_id}/test-metadata` | `CIRCLE_TOKEN` |

---

## Run Modes

### One-Shot
```bash
node dist/cli.js analyse --file flaky-tests.json
node dist/cli.js analyse --file flaky-tests.json --no-slack --no-jira
```

### Daemon (polls DB every N minutes)
```bash
node dist/cli.js daemon
```

### Webhook Server (production)
Listens on `WEBHOOK_PORT=4000`. CI posts to `/webhook/ci-run-complete`. Jobs are queued asynchronously via BullMQ.

---

## Flaky List Input Schema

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

## Production Scale Architecture

| Component | Description |
|---|---|
| Webhook Server | Always-on Node.js HTTP server. Registers CI webhooks, acknowledges immediately, queues jobs async. |
| Job Queue | BullMQ (Redis-backed). One analysis job per CI run. Dead-letter queue for failures. |
| Analysis Workers | Pool of 2–4 Node.js worker processes. Each handles one CI run end-to-end. |
| Trend Database | PostgreSQL (prod) or SQLite (small-scale). 90-day retention policy. |
| Dashboard Metrics | Prometheus `/metrics` endpoint. Pre-built Grafana dashboard JSON. |
| Alert Rules | Alert at >10% flake rate (warning), >20% (critical), new CRITICAL test detected, or >2% week-over-week increase. |

### Kubernetes Deployment
- 2 replicas, `platform-tools` namespace
- Ports: `4000` (webhook receiver), `9090` (Prometheus metrics)
- Resources: `250m–1000m` CPU, `512Mi–1Gi` memory
- Persistent volume for SQLite at `/data/flaky.db`

---

## RCA Quality Assertions

| Assertion | Rule |
|---|---|
| Section presence | Response must contain both `## RCA` and `## FIX` headers |
| Category validity | Must be one of 9 defined values; `UNKNOWN` requires `CONFIDENCE: LOW` |
| Evidence quotes log | EVIDENCE must contain verbatim text from the input log window |
| No generic advice | RECOMMENDATION must not contain: "add error handling", "improve your code", "consider using" |
| Specificity floor | RECOMMENDATION must name a specific file or function |
| CRITICAL + LOW confidence | Flag for human review; do not auto-create Jira ticket |
| Pattern hint alignment | If Claude's category disagrees with pre-classification >20% of the time, investigate `patterns.json` |

---

## Scale Rollout Plan

| Phase | Weeks | Activities | Gate |
|---|---|---|---|
| Phase 1: Pilot | 1–3 | One-shot CLI for one team. Manual flaky list input. Review RCA quality. Calibrate thresholds. | RCA acceptance >70% |
| Phase 2: Automate | 4–6 | GitHub Actions webhook. Auto flaky list from JUnit XML. Slack delivery. Defer Jira. | Delivery latency <15 min |
| Phase 3: Trust | 7–10 | Jira auto-tickets for CRITICAL. PR comment delivery. Engineers act on fix recs in sprint. | Fix implementation >50% |
| Phase 4: Scale | 11–16 | All teams. Kubernetes. Grafana. Prometheus alerting. Monthly prompt tuning. | Org flake rate trending down |
| Ongoing: Optimise | — | Monthly prompt review, update `patterns.json`, tune severity scoring, quarterly accuracy review | Flake rate <3% org-wide |

---

## KPI Targets

| KPI | Target |
|---|---|
| Flaky test rate | <3% org-wide in 16 weeks |
| Mean time to stabilize | <5 days (baseline: >2 weeks) |
| CI green-run rate | >92% without re-run |
| RCA acceptance rate | >75% accuracy (manual survey) |
| Fix implementation rate | >60% of CRITICAL fixes within 2 sprints |
| Report delivery latency | p95 <15 min from CI completion |

---

## Troubleshooting

| Issue | Resolution |
|---|---|
| RCA section empty | Check `system.md` has exact `## RCA`/`## FIX` headers. Increase `TRIAGE_MAX_TOKENS` to 5000. |
| CATEGORY always UNKNOWN | Increase log context window to 100 lines. Verify `patterns.json` loads correctly. |
| Evidence is generic | Add to `system.md`: require verbatim log quotes; if none exist, set `CONFIDENCE: LOW`. |
| Non-specific recommendation | Add to `fix_strategy.md`: require specific file + line pattern + replacement. |
| SQLite write errors in CI | Set `DB_PATH=/tmp/flaky.db` or use `--no-persist` flag. |
| Slack delivery fails silently | Test webhook manually with curl. |
| Jira tickets duplicated | Deduplicate by searching for existing open issues with `flaky-test` label + `testId`. |
| High API cost at scale | Use `claude-haiku-4-5` for initial batch triage; reserve `claude-opus-4-5` for WORSENING/CRITICAL only. |
| Pattern matcher false positives | Reduce weight in `patterns.json`; add minimum score threshold of 2.5. |
| `flakeRate` always at max | Test is consistently failing, not flaky. Increase `FLAKE_MAX_RATE` to 0.90 or investigate regression. |

---

## Extension Opportunities

### Near-Term (Months 1–3)
- **Auto Fix PR Generation** — For `TIMING_ASYNC` and `SHARED_STATE`, generate a patch and open a draft PR
- **Source Code Enriched RCA** — Include test source + implementation under test in Claude prompt
- **Test Owner Routing** — Map test files to `CODEOWNERS`, auto-assign Jira tickets and Slack mentions
- **Historical Pattern Library** — Searchable store of past confirmed RCA + fix pairs for pre-population

### Medium-Term (Months 3–6)
- **Cross-Test Correlation Clustering** — Identify tests that always flake together; single RCA for cluster
- **Pre-Commit Flakiness Warning** — Run pattern matcher as a pre-commit hook on modified test files
- **Flakiness Budget Enforcement** — Per-team flakiness budget; block PR merge if budget exceeded
- **NLP Test Name Clustering** — Embeddings to cluster semantically similar test names across suites

### Advanced
- **Reinforcement Learning from Fixes** — Track resolved vs unresolved fix recs; tune severity scoring
- **Chaos Engineering Integration** — Generate Chaos Toolkit experiments for `RESOURCE_CONTENTION` / `EXTERNAL_DEPENDENCY` categories
- **Multi-Repo Flakiness Intelligence** — Detect correlated spikes across repos from shared infra changes
