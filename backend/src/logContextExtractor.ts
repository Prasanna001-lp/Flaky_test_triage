// src/logContextExtractor.ts
// Extracts relevant 50-line windows around each failure assertion
// Log windows capped at 1,200 chars per CLAUDE.md conventions

import { FlakyRecord, LogContext } from './types';

const WINDOW_LINES = 50;
const MAX_CHARS = 1200;
const MAX_WINDOWS = 3;

const TIMEOUT_PATTERNS = [
  'timeout', 'timed out', 'etimedout', 'exceeded.*ms', 'async callback was not invoked',
];
const FAILURE_MARKERS = [
  'error:', 'exception:', 'fail:', 'assert', 'expect(', 'expected', 'received',
  'at ', 'caused by',
];

export function extractLogContext(record: FlakyRecord): LogContext {
  const windows: string[] = [];
  let hasStackTrace = false;
  let hasTimeoutWarning = false;

  for (const rawLog of record.recentLogs.slice(0, MAX_WINDOWS)) {
    if (!rawLog) continue;

    const lines = rawLog.split('\n');
    const window = extractWindow(lines);
    const capped = window.slice(0, MAX_CHARS);

    if (capped) windows.push(capped);

    if (!hasStackTrace && /^\s+at /.test(rawLog)) hasStackTrace = true;
    if (!hasTimeoutWarning && TIMEOUT_PATTERNS.some((p) => new RegExp(p, 'i').test(rawLog))) {
      hasTimeoutWarning = true;
    }
  }

  return { testId: record.testId, windows, hasStackTrace, hasTimeoutWarning };
}

function extractWindow(lines: string[]): string {
  // Find the primary failure line
  const failureIdx = lines.findIndex((line) =>
    FAILURE_MARKERS.some((m) => line.toLowerCase().includes(m))
  );

  if (failureIdx === -1) {
    // No clear marker — return the whole log up to cap
    return lines.join('\n');
  }

  const start = Math.max(0, failureIdx - WINDOW_LINES);
  const end = Math.min(lines.length, failureIdx + WINDOW_LINES + 1);
  return lines.slice(start, end).join('\n');
}

export function formatLogSections(context: LogContext): string {
  return context.windows
    .map((w, i) => `=== FAILURE ${i + 1} ===\n${w}`)
    .join('\n\n');
}
