// src/types.ts — All shared TypeScript interfaces and types
// Import from this file only — never redefine these locally

export type RootCauseCategory =
  | 'TIMING_ASYNC'
  | 'SHARED_STATE'
  | 'EXTERNAL_DEPENDENCY'
  | 'RESOURCE_CONTENTION'
  | 'DATE_TIME'
  | 'ENVIRONMENT_DRIFT'
  | 'TEST_ORDERING'
  | 'MEMORY_GC'
  | 'UNKNOWN';

export type SeverityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type FixEffort = 'S' | 'M' | 'L' | 'XL';
export type TrendDirection = 'WORSENING' | 'STABLE' | 'IMPROVING';
export type CIPlatform = 'github' | 'gitlab' | 'jenkins' | 'circleci';

// ─── Core domain types ───────────────────────────────────────

export interface FlakyRecord {
  testId: string;
  testName: string;
  suiteName: string;
  filePath?: string;
  flakeRate: number;         // 0.0 – 1.0
  totalRuns: number;
  failureCount: number;
  trend: TrendDirection;
  firstSeenAt: string;       // ISO8601
  lastFailedAt: string;      // ISO8601
  recentLogs: string[];      // Last 3 failure log windows
}

export interface RCAResult {
  testId: string;
  category: RootCauseCategory;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  evidence: string;
  triggerConditions: string[];
  fixRecommendation: string;
  fixEffort: FixEffort;
  expectedImpact: string;
  severity: SeverityLevel;
  severityScore: number;     // 0 – 100
}

export interface TriageItem {
  record: FlakyRecord;
  rca: RCAResult;
}

export interface TriageReport {
  generatedAt: string;       // ISO8601
  totalFlakyTests: number;
  criticalCount: number;
  flakeRateDelta: number;    // Current avg minus previous avg
  items: TriageItem[];
  summaryMarkdown: string;
}

// ─── SQLite persistence ──────────────────────────────────────

export interface TestRunRow {
  id?: number;
  test_id: string;
  test_name: string;
  suite_name: string;
  file_path: string;
  passed: number;            // 1 = passed, 0 = failed
  run_id: string;
  ci_platform: string;
  log_window: string;
  stack_trace: string;
  recorded_at?: string;
}

// ─── CI connector types ──────────────────────────────────────

export interface CIRunResult {
  runId: string;
  platform: CIPlatform;
  repoSlug: string;
  branch: string;
  conclusion: 'success' | 'failure' | 'cancelled' | 'unknown';
  startedAt: string;
  finishedAt: string;
  testResults: NormalisedTestResult[];
}

export interface NormalisedTestResult {
  testId: string;
  testName: string;
  suiteName: string;
  filePath: string;
  passed: boolean;
  duration: number;          // ms
  logWindow: string;
  stackTrace: string;
}

// ─── Pattern matcher types ───────────────────────────────────

export interface PatternRule {
  category: RootCauseCategory;
  patterns: string[];
  weight: number;
}

export interface PatternMatchResult {
  category: RootCauseCategory;
  matchedPatterns: string[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  score: number;
}

// ─── Log context ─────────────────────────────────────────────

export interface LogContext {
  testId: string;
  windows: string[];         // Up to 3 failure log windows, capped at 1200 chars each
  hasStackTrace: boolean;
  hasTimeoutWarning: boolean;
}

// ─── Trend store ─────────────────────────────────────────────

export interface TrendSnapshot {
  snapshotAt: string;        // ISO8601
  suiteName: string;
  flakeRate: number;
  flakyTestCount: number;
  totalTestCount: number;
}
