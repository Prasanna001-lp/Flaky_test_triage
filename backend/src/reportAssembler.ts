// src/reportAssembler.ts
// Builds triage report, ranks by severityScore, computes delta

import { FlakyRecord, RCAResult, TriageItem, TriageReport } from './types';

export function assembleReport(
  pairs: TriageItem[],
  prevAvgFlakeRate?: number
): TriageReport {
  // Sort descending by severityScore
  const items = [...pairs].sort((a, b) => b.rca.severityScore - a.rca.severityScore);

  const total = items.length;
  const criticalCount = items.filter((i) => i.rca.severity === 'CRITICAL').length;
  const avgFlakeRate =
    total > 0 ? items.reduce((s, i) => s + i.record.flakeRate, 0) / total : 0;
  const flakeRateDelta =
    prevAvgFlakeRate !== undefined ? avgFlakeRate - prevAvgFlakeRate : 0;

  const summaryMarkdown = buildMarkdown(items, total, criticalCount, avgFlakeRate, flakeRateDelta);

  return {
    generatedAt: new Date().toISOString(),
    totalFlakyTests: total,
    criticalCount,
    flakeRateDelta,
    items,
    summaryMarkdown,
  };
}

function buildMarkdown(
  items: TriageItem[],
  total: number,
  criticalCount: number,
  avgFlakeRate: number,
  delta: number
): string {
  const deltaStr = `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;
  const lines: string[] = [
    '# Flaky Test Triage Report',
    '',
    `**Generated:** ${new Date().toISOString()}`,
    `**Total flaky tests:** ${total} | **CRITICAL:** ${criticalCount}`,
    `**Average flake rate:** ${(avgFlakeRate * 100).toFixed(1)}% | **Delta vs prior:** ${deltaStr}`,
    '',
    '---',
    '',
    '## Priority Queue (Top 20)',
    '',
    '| # | Test | Suite | Flake% | Trend | Category | Severity | Effort |',
    '|---|------|-------|--------|-------|----------|----------|--------|',
    ...items.slice(0, 20).map((x, i) => {
      const r = x.record;
      const c = x.rca;
      const sevBadge = c.severity === 'CRITICAL' ? `**${c.severity}**` : c.severity;
      return (
        `| ${i + 1} | ${truncate(r.testName, 40)} | ${truncate(r.suiteName, 20)} |` +
        ` ${(r.flakeRate * 100).toFixed(0)}% | ${r.trend} | \`${c.category}\` | ${sevBadge} | ${c.fixEffort} |`
      );
    }),
    '',
    '---',
    '',
    '## Category Breakdown',
    '',
    buildCategoryBreakdown(items),
    '',
    '---',
    '',
    '## Fix Recommendations (CRITICAL + HIGH)',
    '',
    ...items
      .filter((i) => i.rca.severity === 'CRITICAL' || i.rca.severity === 'HIGH')
      .map((x) => buildFixCard(x)),
  ];

  return lines.join('\n');
}

function buildFixCard(item: TriageItem): string {
  const r = item.record;
  const c = item.rca;
  const criticalFlag = c.severity === 'CRITICAL' && c.confidence === 'LOW'
    ? '\n> **HUMAN REVIEW REQUIRED** — CRITICAL severity with LOW confidence. Jira ticket NOT auto-created.\n'
    : '';

  return [
    `### ${r.testName}`,
    '',
    criticalFlag,
    `**Suite:** \`${r.suiteName}\` | **File:** \`${r.filePath ?? 'unknown'}\``,
    `**Category:** \`${c.category}\` | **Confidence:** ${c.confidence} | **Severity:** **${c.severity}** | **Score:** ${c.severityScore.toFixed(1)}`,
    `**Flake rate:** ${(r.flakeRate * 100).toFixed(1)}% over ${r.totalRuns} runs | **Trend:** ${r.trend}`,
    '',
    '**Evidence:**',
    '```',
    c.evidence || '(no evidence captured)',
    '```',
    '',
    `**Trigger conditions:**`,
    ...(c.triggerConditions.length
      ? c.triggerConditions.map((t) => `- ${t}`)
      : ['- (none specified)']),
    '',
    `**Recommended fix (effort: ${c.fixEffort}):**`,
    '```',
    c.fixRecommendation || '(no recommendation)',
    '```',
    '',
    `**Expected impact:** ${c.expectedImpact || '(not specified)'}`,
    '',
    '---',
    '',
  ].join('\n');
}

function buildCategoryBreakdown(items: TriageItem[]): string {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.rca.category] = (counts[item.rca.category] ?? 0) + 1;
  }
  const sorted = Object.entries(counts).sort(([, a], [, b]) => b - a);
  const rows = sorted.map(([cat, count]) => {
    const pct = items.length > 0 ? ((count / items.length) * 100).toFixed(0) : '0';
    return `| \`${cat}\` | ${count} | ${pct}% |`;
  });

  return [
    '| Category | Count | Share |',
    '|----------|-------|-------|',
    ...rows,
  ].join('\n');
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
