# RCA Strategy — Category Decision Guide

Use this guide when selecting the root-cause category. Pick the category that best fits the log evidence. When multiple categories apply, pick the primary cause.

---

## Category Decision Tree

### TIMING_ASYNC
Select when the log shows:
- `Timeout` / `timed out` / `exceeded Nms`
- `UnhandledPromiseRejection`
- `async callback was not invoked`
- `waitFor` condition never met
- A fire-and-forget call that returns before an async side effect completes

Look for: missing `await`, `setTimeout` or `sleep(N)` used instead of condition polling, no drain of a queue or event emitter.

### SHARED_STATE
Select when the log shows:
- Duplicate key / already exists errors
- State leaked from a previous test (e.g. global variable still set)
- Tests that pass in isolation but fail in full suite run
- Order-dependent failures (test N fails only when test M ran first)

Look for: module-level variables, singletons, missing `beforeEach` reset, `jest.resetModules()` not called.

### EXTERNAL_DEPENDENCY
Select when the log shows:
- `ECONNREFUSED`, `ENOTFOUND`, `socket hang up`
- HTTP 429 (rate limit), 503 (service unavailable)
- `fetch failed`, `network error`, `getaddrinfo`
- Real database connection errors
- Third-party API timeout

Look for: no mock/stub for external calls, real HTTP calls in unit tests, missing `nock` / `msw` / `jest.mock`.

### RESOURCE_CONTENTION
Select when the log shows:
- `EADDRINUSE` / `address already in use`
- Port conflict between parallel test workers
- `EBUSY` / file lock errors
- Worker crash under parallel execution
- CPU saturation causing unexpected delays

Look for: hardcoded port numbers, no dynamic port assignment, missing `--maxWorkers` cap.

### DATE_TIME
Select when the log shows:
- Assertion failures involving timestamps or dates
- Timezone-related mismatches (`UTC`, `DST`, offset differences)
- `new Date()` or `Date.now()` in assertions
- Tests that fail only at certain times of day or in different timezones

Look for: wall-clock time in assertions, hardcoded date strings, missing `jest.useFakeTimers()` or equivalent.

### ENVIRONMENT_DRIFT
Select when the log shows:
- `ENOENT` / `no such file or directory`
- Missing environment variable
- Path separator differences (`\` vs `/`)
- Locale-specific output differences
- CI-only failures with no code change

Look for: hardcoded absolute paths, `process.env.VAR` without default, OS-specific assumptions.

### TEST_ORDERING
Select when the log shows:
- Resource not found that should have been created by setup
- State not cleaned up from prior test
- Test assumes a prior test ran first
- Explicit dependency on test execution order

Look for: missing `beforeEach`/`afterEach`, shared database state, test relying on global setup from another test file.

### MEMORY_GC
Select when the log shows:
- `JavaScript heap out of memory`
- GC pauses causing unexpected timeouts
- Non-deterministic object finalisation
- Memory pressure under large test suites

Look for: large in-memory datasets, missing explicit cleanup, reliance on garbage collector for resource release.

---

## Confidence Calibration

- **HIGH**: Log provides a direct, verbatim quote that clearly identifies the category. Fix is unambiguous.
- **MEDIUM**: Log strongly suggests the category but one key detail is missing. Fix is probable but may need verification.
- **LOW**: Log is insufficient, truncated, or ambiguous. Category is a best guess. Recommend capturing more log context.
