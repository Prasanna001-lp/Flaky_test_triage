// src/mockInference.ts
// Mock inference — returns realistic RCA responses without calling Claude API
// Used for testing the full pipeline without an ANTHROPIC_API_KEY

import { FlakyRecord, RootCauseCategory } from './types';
import { preClassify } from './patternMatcher';

const MOCK_RESPONSES: Record<RootCauseCategory, (record: FlakyRecord) => string> = {
  TIMING_ASYNC: (r) => `
## RCA
CATEGORY: TIMING_ASYNC
CONFIDENCE: HIGH
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'Timeout - Async callback was not invoked within the timeout'}"
  The log shows an async callback timeout and an unhandled promise rejection indicating
  a fire-and-forget call that returns before the async side effect completes.
TRIGGER_CONDITIONS:
  - Manifests under CI CPU load when runners exceed 50% utilisation
  - Worsens with --maxWorkers > 4 due to resource contention between workers

## FIX
EFFORT: M
SEVERITY: HIGH
SEVERITY_SCORE: ${(r.flakeRate * 100 * 3).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, locate the async call that is not being awaited.
  Change: someAsyncOperation()  // fire-and-forget
  To:     await someAsyncOperation()
  If the call must remain non-blocking, add explicit drain in afterEach:
    afterEach(async () => { await queue.drain(); })
  Also add jest.setTimeout(10000) at the top of the test file to handle slow CI runners.
EXPECTED_IMPACT: Eliminates ~90% of flakiness. Remaining 10% addressable with --maxWorkers=2.
`.trim(),

  SHARED_STATE: (r) => `
## RCA
CATEGORY: SHARED_STATE
CONFIDENCE: HIGH
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'State from previous test not cleaned up'}"
  Test modifies module-level or global state and does not restore it.
  Subsequent tests observe dirty state from prior test causing order-dependent failures.
TRIGGER_CONDITIONS:
  - Fails when tests run in a specific order
  - Passes when run in isolation with jest --testPathPattern

## FIX
EFFORT: M
SEVERITY: HIGH
SEVERITY_SCORE: ${(r.flakeRate * 100 * 2.5).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, add a beforeEach reset:
    beforeEach(() => {
      jest.resetModules()
      MyService.instance = null  // reset singleton
    })
  Replace module-level singleton with factory pattern:
    // Remove: const service = new MyService()  // top of file
    // Add in beforeEach: const service = new MyService()
  Add to jest.config: randomize: true to surface ordering bugs early.
EXPECTED_IMPACT: Eliminates order-dependent failures entirely.
`.trim(),

  EXTERNAL_DEPENDENCY: (r) => `
## RCA
CATEGORY: EXTERNAL_DEPENDENCY
CONFIDENCE: HIGH
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'ECONNREFUSED - connection refused to external service'}"
  Test calls a real external API or database. Network latency, rate limits,
  or service unavailability cause intermittent failures in CI.
TRIGGER_CONDITIONS:
  - Fails when external service is unavailable or rate-limited
  - Fails under network latency in CI environment

## FIX
EFFORT: M
SEVERITY: ${r.flakeRate > 0.3 ? 'CRITICAL' : 'HIGH'}
SEVERITY_SCORE: ${(r.flakeRate * 100 * 4).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, replace the real external call with a mock:
    jest.mock('../services/dbService')
    const mockQuery = jest.fn().mockResolvedValue({ rows: [{ id: 1 }] })
    ;(dbService.query as jest.Mock) = mockQuery
  For integration tests that must use real connections, add retry logic:
    await retry(() => connectToDb(), { retries: 3, minTimeout: 500 })
  Add beforeAll connection check with a clear error message if service is unavailable.
EXPECTED_IMPACT: Eliminates all network-related flakiness. Integration tests stabilised with retry.
`.trim(),

  RESOURCE_CONTENTION: (r) => `
## RCA
CATEGORY: RESOURCE_CONTENTION
CONFIDENCE: HIGH
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'EADDRINUSE - address already in use'}"
  Port conflict or file lock contention under parallel test execution.
  Hardcoded port numbers cause EADDRINUSE when multiple workers start servers simultaneously.
TRIGGER_CONDITIONS:
  - Manifests exclusively under parallel test execution with --maxWorkers > 1
  - Does not reproduce when tests run serially with --runInBand

## FIX
EFFORT: S
SEVERITY: HIGH
SEVERITY_SCORE: ${(r.flakeRate * 100 * 3.5).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, replace the hardcoded port with a dynamic one:
    // Remove: const PORT = 3001
    // Add:
    import getPort from 'get-port'
    const PORT = await getPort()
    server = app.listen(PORT)
  Install: npm install get-port
  In jest.config.ts, cap workers to prevent CPU oversubscription:
    maxWorkers: '50%'
EXPECTED_IMPACT: Eliminates all port-conflict flakiness across parallel workers.
`.trim(),

  DATE_TIME: (r) => `
## RCA
CATEGORY: DATE_TIME
CONFIDENCE: MEDIUM
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'Timestamp assertion failed - timezone mismatch'}"
  Test uses wall-clock time in assertions or hardcodes specific timestamps.
  Timezone differences between CI and developer machines cause intermittent failures.
TRIGGER_CONDITIONS:
  - Fails in CI (UTC) but passes locally (different timezone)
  - Fails at specific times of day due to date boundary crossing

## FIX
EFFORT: S
SEVERITY: MEDIUM
SEVERITY_SCORE: ${(r.flakeRate * 100 * 2).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, freeze time with fake timers:
    beforeEach(() => { jest.useFakeTimers() })
    afterEach(() => { jest.useRealTimers() })
  Replace wall-clock assertion:
    // Remove: expect(result.createdAt).toBe(new Date().toISOString())
    // Add:    expect(new Date(result.createdAt).getTime()).toBeCloseTo(Date.now(), -3)
  Set timezone in CI: TZ=UTC in your CI environment variables.
EXPECTED_IMPACT: Eliminates timezone-related flakiness. Tests pass consistently across environments.
`.trim(),

  ENVIRONMENT_DRIFT: (r) => `
## RCA
CATEGORY: ENVIRONMENT_DRIFT
CONFIDENCE: MEDIUM
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'ENOENT - no such file or directory'}"
  Test passes locally but fails in CI due to missing environment variables,
  OS path differences, or unpinned CI image versions.
TRIGGER_CONDITIONS:
  - Fails only in CI environment, never locally
  - Fails after CI image update or Node version upgrade

## FIX
EFFORT: M
SEVERITY: MEDIUM
SEVERITY_SCORE: ${(r.flakeRate * 100 * 2).toFixed(1)}
RECOMMENDATION:
  Create a .env.test file with all required test environment variables:
    API_BASE_URL=http://localhost:3000
    NODE_ENV=test
  In ${r.filePath ?? 'test file'}, replace hardcoded paths:
    // Remove: const configPath = '/etc/app/config.json'
    // Add:    const configPath = path.join(process.cwd(), 'config', 'test.json')
  Pin CI image version in .gitlab-ci.yml:
    image: node:20.14.0-alpine3.19  // exact version, not :lts
EXPECTED_IMPACT: Eliminates environment-specific failures. Consistent results across all environments.
`.trim(),

  TEST_ORDERING: (r) => `
## RCA
CATEGORY: TEST_ORDERING
CONFIDENCE: MEDIUM
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'Resource not found - expected setup from prior test'}"
  Test assumes a prior test has run and created necessary state.
  Fails when test order changes or when run in isolation.
TRIGGER_CONDITIONS:
  - Fails when tests are randomised or run in isolation
  - Passes only when the full suite runs in a specific order

## FIX
EFFORT: M
SEVERITY: MEDIUM
SEVERITY_SCORE: ${(r.flakeRate * 100 * 2).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, make the test fully self-contained:
    beforeEach(async () => {
      testUser = await createTestUser({ email: 'test@example.com' })
      testSession = await createTestSession(testUser.id)
    })
    afterEach(async () => {
      await deleteTestUser(testUser.id)
      await deleteTestSession(testSession.id)
    })
  Remove any reliance on state created by describe blocks in other files.
EXPECTED_IMPACT: Test passes reliably in any order and when run in isolation.
`.trim(),

  MEMORY_GC: (r) => `
## RCA
CATEGORY: MEMORY_GC
CONFIDENCE: LOW
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? 'JavaScript heap out of memory'}"
  Test is sensitive to garbage collection timing or memory pressure.
  Non-deterministic GC pauses cause unexpected timeouts in memory-intensive suites.
TRIGGER_CONDITIONS:
  - Manifests under memory pressure with large test suites
  - Worsens when multiple suites run in the same worker process

## FIX
EFFORT: L
SEVERITY: MEDIUM
SEVERITY_SCORE: ${(r.flakeRate * 100 * 1.5).toFixed(1)}
RECOMMENDATION:
  Increase heap size for memory-intensive suites in package.json:
    "test": "node --max-old-space-size=4096 node_modules/.bin/jest"
  In ${r.filePath ?? 'test file'}, add explicit teardown — do not rely on GC:
    afterEach(() => {
      largeDataset = null
      cache.clear()
      buffer = Buffer.alloc(0)
    })
  Consider splitting large test files into smaller focused suites.
EXPECTED_IMPACT: Reduces GC-related flakiness by 70%. Full elimination requires suite restructuring.
`.trim(),

  UNKNOWN: (r) => `
## RCA
CATEGORY: UNKNOWN
CONFIDENCE: LOW
EVIDENCE:
  "${r.recentLogs[0]?.slice(0, 200) ?? '(insufficient log context)'}"
  Log context is insufficient to determine a specific root cause category.
  Additional information is needed: full stack trace, CI environment metadata,
  and whether the test fails consistently or intermittently in isolation.
TRIGGER_CONDITIONS:
  - Trigger conditions cannot be determined from available log context
  - Manual investigation required

## FIX
EFFORT: M
SEVERITY: MEDIUM
SEVERITY_SCORE: ${(r.flakeRate * 100).toFixed(1)}
RECOMMENDATION:
  In ${r.filePath ?? 'test file'}, add more logging to capture the failure context:
    console.log('[test-debug] state before assertion:', JSON.stringify(state))
  Increase the log context window — run the test with --verbose flag.
  Re-run with --runInBand to check if parallelism is involved.
  Check CI environment variables match local environment.
EXPECTED_IMPACT: Unknown until root cause is identified. Manual review required.
`.trim(),
};

export function generateMockRCA(record: FlakyRecord): string {
  const combined = record.recentLogs.join('\n');
  const hint = preClassify(combined);
  const category = hint.category !== 'UNKNOWN' ? hint.category : 'UNKNOWN';
  const generator = MOCK_RESPONSES[category] ?? MOCK_RESPONSES.UNKNOWN;
  return generator(record);
}

export async function runMockRCABatch(records: FlakyRecord[]): Promise<string[]> {
  console.log('[mock] Generating mock RCA responses (no API key required)...');
  return records.map((r) => {
    process.stderr.write('.');
    return generateMockRCA(r);
  });
}
