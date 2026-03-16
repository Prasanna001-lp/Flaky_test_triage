# Flaky Test Triage Assistant — Claude Code Instructions

## Project Purpose

This is a Claude Code-powered Node.js/TypeScript service that detects flaky tests in CI pipelines, performs root-cause analysis (RCA) on each one using the Anthropic SDK, and delivers prioritised fix recommendations to QA engineers and SREs via Slack, Jira, and PR comments.

Full specification: `spec.md`

---

## Tech Stack

- **Runtime:** Node.js v20 LTS, TypeScript
- **AI:** `@anthropic-ai/sdk` — streaming inference via `client.messages.stream()`
- **Database:** `better-sqlite3` (dev/small-scale), PostgreSQL (production)
- **CI clients:** `axios`
- **Log parsing:** `xml2js` (JUnit XML), custom (raw logs)
- **Prompt templating:** Handlebars
- **Output validation:** `zod`
- **Delivery:** `@slack/webhook`, `jira.js`
- **CLI:** `commander`
- **Job queue (production):** BullMQ + Redis

---

## Project Structure

```
src/
  cli.ts                # Entry point — one-shot | daemon | webhook modes
  ciConnector.ts        # CI API clients (GitHub, GitLab, Jenkins, CircleCI)
  logNormaliser.ts      # Raw log + JUnit XML → RunRecord
  flakinessDetector.ts  # Rolling-window flake-rate analysis + SQLite persistence
  patternMatcher.ts     # Regex rule-based pre-classification (reads rules/patterns.json)
  logContextExtractor.ts# Extracts relevant log windows per flaky test
  promptBuilder.ts      # Assembles system + user prompt per test
  inference.ts          # Claude SDK streaming wrapper + batch processor
  rcaParser.ts          # Parses structured fields from Claude's response
  reportAssembler.ts    # Builds triage report, ranks by severityScore, delta calc
  trendStore.ts         # SQLite time-series persistence for flake rates
  deliveryAdapters.ts   # Slack, Jira, PR comment, and file output
  types.ts              # All shared TypeScript interfaces and types
prompts/
  system.md             # Master system prompt — defines exact RCA + FIX output format
  rca_strategy.md       # Additional RCA reasoning rules
  fix_strategy.md       # Fix recommendation rules
rules/
  patterns.json         # Regex pattern → RootCauseCategory mappings with weights
```

---

## Core Types (src/types.ts)

Always import shared types from `./types` — never redefine them locally.

```typescript
type RootCauseCategory =
  | 'TIMING_ASYNC' | 'SHARED_STATE' | 'EXTERNAL_DEPENDENCY'
  | 'RESOURCE_CONTENTION' | 'DATE_TIME' | 'ENVIRONMENT_DRIFT'
  | 'TEST_ORDERING' | 'MEMORY_GC' | 'UNKNOWN';

type SeverityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
type FixEffort = 'S' | 'M' | 'L' | 'XL';
```

Key interfaces: `FlakyRecord`, `RCAResult`, `TriageReport` — see `src/types.ts`.

---

## Claude SDK Usage

Always use streaming inference. The wrapper lives in `src/inference.ts`.

```typescript
import Anthropic from '@anthropic-ai/sdk';
const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

const stream = await client.messages.stream({
  model: process.env.TRIAGE_MODEL ?? 'claude-opus-4-5',
  max_tokens: +(process.env.TRIAGE_MAX_TOKENS ?? 4000),
  system,
  messages: [{ role: 'user', content: user }],
});
for await (const chunk of stream) {
  if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta')
    raw += chunk.delta.text;
}
```

- Use `runRCABatch()` in `inference.ts` for concurrent processing — respects `BATCH_CONCURRENCY` (default: 3)
- Check `msg.stop_reason === 'max_tokens'` and warn if hit
- Use `claude-haiku-4-5` for high-volume batch triage; `claude-opus-4-5` for WORSENING/CRITICAL only

---

## Claude Output Contract

`prompts/system.md` defines the strict output format. `rcaParser.ts` parses it.

Claude must return exactly:
```
## RCA
CATEGORY: <one of 9 values>
CONFIDENCE: <HIGH | MEDIUM | LOW>
EVIDENCE:
  <verbatim quote from log>
TRIGGER_CONDITIONS:
  - <condition>

## FIX
EFFORT: <S | M | L | XL>
SEVERITY: <CRITICAL | HIGH | MEDIUM | LOW>
SEVERITY_SCORE: <float 0-100>
RECOMMENDATION:
  <specific file + line pattern + replacement>
EXPECTED_IMPACT: <what this achieves>
```

**Never modify the system prompt structure without also updating `rcaParser.ts`** — the parser uses regex field extraction keyed to this exact format.

---

## Flakiness Detection Rules

Implemented in `src/flakinessDetector.ts`:

- A test is flaky if: `FLAKE_MIN_RATE (5%) ≤ flakeRate ≤ FLAKE_MAX_RATE (80%)`
- Minimum 3 recorded runs required before evaluation
- Rolling window: last `FLAKE_WINDOW` (default 30) runs
- Trend: compare failure rate of last 10 runs vs prior 10
  - `> old + 0.1` → `WORSENING`
  - `< old - 0.1` → `IMPROVING`
  - else → `STABLE`

---

## Pattern Matcher

`src/patternMatcher.ts` runs before Claude to provide a category hint.

- Rules defined in `rules/patterns.json` — extend this file for team-specific error signatures
- Each rule has `category`, `patterns[]` (lowercase substrings), and `weight`
- Confidence thresholds: score ≥ 3 → HIGH, ≥ 1.5 → MEDIUM, else LOW
- Only use the hint if total score > 2.5 to avoid false positives
- If Claude's category disagrees with pre-classification >20% of the time, review `patterns.json`

---

## Severity Scoring

```
severityScore = flakeRate × blastRadius × criticality
```

- Triage report sorts descending by `severityScore`
- `CRITICAL` severity automatically triggers Jira ticket creation
- Do NOT auto-create Jira tickets when `SEVERITY=CRITICAL` + `CONFIDENCE=LOW` — flag for human review

---

## Environment Variables

Copy `.env.example` to `.env`. Required variable:

```env
ANTHROPIC_API_KEY=sk-ant-...
```

Key optional variables:
```env
TRIAGE_MODEL=claude-opus-4-5
TRIAGE_MAX_TOKENS=4000
BATCH_CONCURRENCY=3
FLAKE_WINDOW=30
FLAKE_MIN_RATE=0.05
FLAKE_MAX_RATE=0.80
CI_PLATFORM=github          # github | gitlab | jenkins | circleci
DB_PATH=./data/flaky.db
REPORT_OUTPUT_DIR=./reports
RUN_MODE=one-shot           # one-shot | daemon | webhook
DAEMON_INTERVAL_MINUTES=30
WEBHOOK_PORT=4000
```

---

## Build & Run

```bash
# Build
npx tsc

# One-shot analysis (local review, no delivery)
node dist/cli.js analyse --file flaky-tests.json --no-slack --no-jira

# One-shot with full delivery
node dist/cli.js analyse --file flaky-tests.json

# Persistent daemon (re-triages every DAEMON_INTERVAL_MINUTES)
node dist/cli.js daemon

# Smoke test
export ANTHROPIC_API_KEY=sk-ant-...
node dist/cli.js analyse --file /tmp/smoke-flaky.json --no-slack --no-jira
```

---

## Flaky List Input Format

`analyse` command expects a JSON array of `FlakyRecord` objects:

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
    "recentLogs": ["...log window 1...", "...log window 2..."]
  }
]
```

---

## RCA Quality Rules

When writing or modifying prompt files or the RCA parser, enforce these invariants:

| Rule | Detail |
|---|---|
| Section headers | Response must contain both `## RCA` and `## FIX` — missing either is a prompt regression |
| Verbatim evidence | EVIDENCE must quote text that appears literally in the log input |
| No generic advice | RECOMMENDATION must never contain: "add error handling", "improve your code", "consider using" |
| Specificity required | RECOMMENDATION must name a specific file/function |
| CRITICAL + LOW | Flag for human review; skip Jira auto-creation |

---

## Delivery Adapters (src/deliveryAdapters.ts)

- `sendToSlack(report)` — posts summary block to `SLACK_WEBHOOK_URL`; no-op if env var unset
- `createJiraTickets(report)` — creates Bug tickets for CRITICAL items only; skips if Jira env vars unset
- `writeReportFiles(report)` — writes `reports/triage-<timestamp>.md` and `.json`

---

## SQLite Schema

`flakinessDetector.ts` manages the `test_runs` table:

```sql
CREATE TABLE IF NOT EXISTS test_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  test_id      TEXT NOT NULL,
  test_name    TEXT NOT NULL,
  suite_name   TEXT NOT NULL,
  file_path    TEXT,
  passed       INTEGER NOT NULL,
  run_id       TEXT NOT NULL,
  ci_platform  TEXT NOT NULL,
  log_window   TEXT,
  stack_trace  TEXT,
  recorded_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```

In CI environments, set `DB_PATH=/tmp/flaky.db` if the workspace is read-only.

---

## Key Conventions

- All source files are TypeScript in `src/` — compile to `dist/` before running
- Environment config via `dotenv` — always `import 'dotenv/config'` at the top of `cli.ts`
- Prompt files are loaded at runtime from `prompts/` using `fs.readFileSync` — do not bundle them
- `patterns.json` is imported directly as a module — keep it valid JSON
- Batch Claude calls use controlled concurrency via `runRCABatch()` — never call `runRCA()` in an unbounded `Promise.all()`
- Log windows are capped at 1,200 chars per failure in `promptBuilder.ts` to control token usage
- Reports are written to `REPORT_OUTPUT_DIR` (default `./reports`) with ISO timestamp in filename

---

## Production Deployment Notes

- Run mode `webhook`: Node.js HTTP server on port 4000, CI posts to `/webhook/ci-run-complete`
- Job queue: BullMQ (Redis-backed) — one job per CI run completion
- Database: PostgreSQL for production; SQLite for small-scale or local
- Kubernetes: 2 replicas, `platform-tools` namespace, PVC at `/data/flaky.db`
- Metrics: Prometheus `/metrics` on port 9090
- Alerts: warn at >10% flake rate, critical at >20%, or >2% week-over-week increase
