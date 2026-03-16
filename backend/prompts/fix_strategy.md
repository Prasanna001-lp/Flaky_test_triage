# Fix Strategy — Recommendation Rules

Every RECOMMENDATION must follow these rules. No exceptions.

---

## Prohibited Phrases

Never write any of the following in a RECOMMENDATION:
- "add error handling"
- "improve your code"
- "consider using"
- "you might want to"
- "it would be good to"
- "generally speaking"
- "best practice is"

If you catch yourself writing any of the above, stop and replace with a specific code-level instruction tied to the evidence.

---

## Fix Templates by Category

### TIMING_ASYNC
```
In <file>:<line>, change:
  someAsyncCall()  // fire-and-forget
To:
  await someAsyncCall()

If non-blocking behaviour is required, add explicit drain in afterEach:
  afterEach(async () => { await queue.drain(); })

Add jest.setTimeout(10000) at top of test file if CI runners are slow.
```

### SHARED_STATE
```
In <file>:<line>, add beforeEach reset:
  beforeEach(() => {
    MyService.reset()  // or re-instantiate singleton
  })

Replace singleton pattern:
  // Remove: const instance = new MyService()  // module-level
  // Add in beforeEach: const instance = new MyService()

Add to jest config: randomize test order to surface ordering bugs early.
```

### EXTERNAL_DEPENDENCY
```
In <test file>, mock the external call:
  jest.mock('../services/emailService')
  const mockSend = jest.fn().mockResolvedValue({ success: true })
  ;(emailService.send as jest.Mock) = mockSend

If integration test, add retry with backoff:
  await retry(() => callExternalApi(), { retries: 3, minTimeout: 500 })
```

### RESOURCE_CONTENTION
```
In <test file>, replace hardcoded port:
  // Remove: const PORT = 3001
  // Add:
  import getPort from 'get-port'
  const PORT = await getPort()

In jest.config: set maxWorkers to prevent CPU oversubscription:
  maxWorkers: '50%'
```

### DATE_TIME
```
In <test file>:
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

Replace wall-clock assertion:
  // Remove: expect(result.createdAt).toBe(new Date().toISOString())
  // Add:    expect(result.createdAt).toBeDefined()
  //         expect(new Date(result.createdAt).getTime()).toBeCloseTo(Date.now(), -3)
```

### ENVIRONMENT_DRIFT
```
In <file>, replace hardcoded path:
  // Remove: const configPath = '/etc/app/config.json'
  // Add:    const configPath = path.join(process.cwd(), 'config.json')

Add missing env var default:
  const baseUrl = process.env.API_BASE_URL ?? 'http://localhost:3000'

Pin CI image in workflow:
  image: node:20.14.0-alpine3.19  // pin exact version, not :lts
```

### TEST_ORDERING
```
Make test self-contained — move setup inside the test or beforeEach:
  beforeEach(async () => {
    user = await createTestUser()  // don't rely on prior test's user
  })
  afterEach(async () => {
    await deleteTestUser(user.id)
  })
```

### MEMORY_GC
```
In <test file or jest.config>:
  // Increase heap for memory-intensive suite:
  // node --max-old-space-size=4096 node_modules/.bin/jest

Add explicit teardown — don't rely on GC:
  afterEach(() => {
    largeBuffer = null  // explicit release
    cache.clear()
  })
```

---

## Effort Sizing Guide

| Effort | Time | Typical Scenario |
|--------|------|-----------------|
| S | < 1 hour | Add single `await`, add `beforeEach` reset, fix one hardcoded value |
| M | 1–4 hours | Replace real API call with mock, add retry logic, fix port assignment |
| L | 0.5–2 days | Refactor singleton to factory, add test isolation layer, fix env drift across CI |
| XL | > 2 days | Redesign shared test infrastructure, extract integration test suite |

---

## Severity Score Formula

```
severityScore = flakeRate × blastRadius × criticality
```

Where:
- **flakeRate**: 0.0–1.0 (from test history)
- **blastRadius**: 1 (isolated test) → 3 (blocks entire suite) → 5 (blocks CI for all PRs)
- **criticality**: 1 (non-critical path) → 3 (user-facing feature) → 5 (auth / payments / data integrity)

Score examples:
- 0.25 flakeRate × 3 blastRadius × 3 criticality = **22.5** → HIGH
- 0.60 flakeRate × 4 blastRadius × 4 criticality = **96.0** → CRITICAL
- 0.10 flakeRate × 1 blastRadius × 1 criticality = **1.0** → LOW
