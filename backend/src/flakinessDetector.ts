// src/flakinessDetector.ts
// Rolling-window flake-rate analysis + SQLite persistence
// Uses node-sqlite3-wasm (pure WASM — no native compilation required)

import { Database } from 'node-sqlite3-wasm';
import fs from 'fs';
import path from 'path';
import { FlakyRecord, TestRunRow, TrendDirection } from './types';

let db: InstanceType<typeof Database>;

export function initDB(): void {
  const dbPath = process.env.DB_PATH ?? './data/flaky.db';
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new Database(dbPath);

  db.exec(`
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
    CREATE INDEX IF NOT EXISTS idx_test_id ON test_runs(test_id);
    CREATE INDEX IF NOT EXISTS idx_recorded_at ON test_runs(recorded_at);
  `);
}

export function recordTestRun(row: Omit<TestRunRow, 'id' | 'recorded_at'>): void {
  db.prepare(`
    INSERT INTO test_runs
      (test_id, test_name, suite_name, file_path, passed, run_id, ci_platform, log_window, stack_trace)
    VALUES
      (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run([
    row.test_id,
    row.test_name,
    row.suite_name,
    row.file_path ?? '',
    row.passed,
    row.run_id,
    row.ci_platform,
    row.log_window ?? '',
    row.stack_trace ?? '',
  ]);
}

export function computeFlakyRecords(windowSize?: number): FlakyRecord[] {
  const window = windowSize ?? +(process.env.FLAKE_WINDOW ?? 30);
  const minRate = +(process.env.FLAKE_MIN_RATE ?? 0.05);
  const maxRate = +(process.env.FLAKE_MAX_RATE ?? 0.80);

  const rows = db.prepare(`
    SELECT test_id, test_name, suite_name, file_path,
      COUNT(*)                                              AS total,
      SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END)          AS failures,
      MIN(recorded_at)                                      AS first_seen,
      MAX(CASE WHEN passed = 0 THEN recorded_at END)        AS last_failed
    FROM (
      SELECT * FROM test_runs
      ORDER BY recorded_at DESC
      LIMIT ?
    )
    GROUP BY test_id
    HAVING total >= 3
  `).all([window * 200]) as Array<{
    test_id: string; test_name: string; suite_name: string; file_path: string | null;
    total: number; failures: number; first_seen: string; last_failed: string | null;
  }>;

  return rows
    .map((t) => {
      const flakeRate = t.failures / t.total;
      return {
        testId: t.test_id,
        testName: t.test_name,
        suiteName: t.suite_name,
        filePath: t.file_path ?? undefined,
        flakeRate,
        totalRuns: t.total,
        failureCount: t.failures,
        trend: computeTrend(t.test_id),
        firstSeenAt: t.first_seen,
        lastFailedAt: t.last_failed ?? '',
        recentLogs: getRecentLogs(t.test_id, 3),
      } satisfies FlakyRecord;
    })
    .filter((r) => r.flakeRate >= minRate && r.flakeRate <= maxRate);
}

function computeTrend(testId: string): TrendDirection {
  const rows = db.prepare(
    'SELECT passed FROM test_runs WHERE test_id = ? ORDER BY recorded_at DESC LIMIT 20'
  ).all([testId]) as Array<{ passed: number }>;

  if (rows.length < 6) return 'STABLE';

  const recent = rows.slice(0, 10);
  const older = rows.slice(10);

  const recentFailRate = recent.filter((r) => !r.passed).length / recent.length;
  const olderFailRate = older.length
    ? older.filter((r) => !r.passed).length / older.length
    : recentFailRate;

  if (recentFailRate > olderFailRate + 0.1) return 'WORSENING';
  if (recentFailRate < olderFailRate - 0.1) return 'IMPROVING';
  return 'STABLE';
}

function getRecentLogs(testId: string, n: number): string[] {
  return (
    db.prepare(
      'SELECT log_window FROM test_runs WHERE test_id = ? AND passed = 0 ORDER BY recorded_at DESC LIMIT ?'
    ).all([testId, n]) as Array<{ log_window: string | null }>
  ).map((r) => r.log_window ?? '');
}

export function getDB(): InstanceType<typeof Database> {
  return db;
}
