// src/trendStore.ts
// SQLite time-series persistence for flake rates
// Uses node-sqlite3-wasm (no native compilation)

import { getDB } from './flakinessDetector';
import { TrendSnapshot } from './types';

export function initTrendStore(): void {
  const db = getDB();
  db.exec(`
    CREATE TABLE IF NOT EXISTS trend_snapshots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_at     TEXT NOT NULL DEFAULT (datetime('now')),
      suite_name      TEXT NOT NULL,
      flake_rate      REAL NOT NULL,
      flaky_count     INTEGER NOT NULL,
      total_count     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshot_at ON trend_snapshots(snapshot_at);
    CREATE INDEX IF NOT EXISTS idx_suite_name ON trend_snapshots(suite_name);
  `);
}

export function recordSnapshot(snapshot: Omit<TrendSnapshot, 'snapshotAt'>): void {
  const db = getDB();
  db.prepare(`
    INSERT INTO trend_snapshots (suite_name, flake_rate, flaky_count, total_count)
    VALUES (?, ?, ?, ?)
  `).run([snapshot.suiteName, snapshot.flakeRate, snapshot.flakyTestCount, snapshot.totalTestCount]);
}

export function recordSnapshots(snapshots: Omit<TrendSnapshot, 'snapshotAt'>[]): void {
  if (!snapshots.length) return;
  const db = getDB();

  // Manual transaction — node-sqlite3-wasm does not have .transaction() helper
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(`
      INSERT INTO trend_snapshots (suite_name, flake_rate, flaky_count, total_count)
      VALUES (?, ?, ?, ?)
    `);
    for (const s of snapshots) {
      stmt.run([s.suiteName, s.flakeRate, s.flakyTestCount, s.totalTestCount]);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function queryTrend(suiteName: string, lookbackDays = 7): {
  current: number;
  prior: number;
  direction: 'WORSENING' | 'STABLE' | 'IMPROVING';
} {
  const db = getDB();

  const current = db.prepare(`
    SELECT AVG(flake_rate) AS avg_rate
    FROM trend_snapshots
    WHERE suite_name = ?
      AND snapshot_at >= datetime('now', '-3 days')
  `).get([suiteName]) as { avg_rate: number | null };

  const prior = db.prepare(`
    SELECT AVG(flake_rate) AS avg_rate
    FROM trend_snapshots
    WHERE suite_name = ?
      AND snapshot_at >= datetime('now', '-${lookbackDays} days')
      AND snapshot_at <  datetime('now', '-3 days')
  `).get([suiteName]) as { avg_rate: number | null };

  const c = current?.avg_rate ?? 0;
  const p = prior?.avg_rate ?? c;

  const direction =
    c > p + 0.02 ? 'WORSENING' : c < p - 0.02 ? 'IMPROVING' : 'STABLE';

  return { current: c, prior: p, direction };
}

export function getOrgFlakeRate(): number {
  const db = getDB();
  const row = db.prepare(`
    SELECT AVG(flake_rate) AS avg_rate
    FROM trend_snapshots
    WHERE snapshot_at >= datetime('now', '-1 day')
  `).get([]) as { avg_rate: number | null };
  return row?.avg_rate ?? 0;
}

export function exportTrendCSV(): string {
  const db = getDB();
  const rows = db.prepare(
    'SELECT snapshot_at, suite_name, flake_rate, flaky_count, total_count FROM trend_snapshots ORDER BY snapshot_at ASC'
  ).all([]) as Array<{
    snapshot_at: string; suite_name: string; flake_rate: number;
    flaky_count: number; total_count: number;
  }>;

  const header = 'snapshot_at,suite_name,flake_rate,flaky_count,total_count';
  const dataRows = rows.map(
    (r) => `${r.snapshot_at},${r.suite_name},${r.flake_rate},${r.flaky_count},${r.total_count}`
  );
  return [header, ...dataRows].join('\n');
}
