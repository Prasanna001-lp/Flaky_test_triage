// src/deliveryAdapters.ts
// Slack, Jira, PR comment, and file output delivery

import { IncomingWebhook } from '@slack/webhook';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { TriageReport, TriageItem } from './types';

// ─── Slack ───────────────────────────────────────────────────

export async function sendToSlack(report: TriageReport): Promise<void> {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return; // no-op if not configured

  const hook = new IncomingWebhook(url);
  const icon = report.criticalCount > 0 ? ':red_circle:' : ':large_yellow_circle:';
  const deltaStr = `${report.flakeRateDelta >= 0 ? '+' : ''}${(report.flakeRateDelta * 100).toFixed(1)}%`;

  const topItems = report.items
    .slice(0, 5)
    .map((x, i) => `${i + 1}. \`${x.record.testName}\` — *${x.rca.severity}* (${x.rca.category})`)
    .join('\n');

  await hook.send({
    text: `${icon} *Flaky Test Triage* — ${report.totalFlakyTests} flaky tests detected`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `${icon} Flaky Test Triage Report` },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Total flaky:*\n${report.totalFlakyTests}` },
          { type: 'mrkdwn', text: `*CRITICAL:*\n${report.criticalCount}` },
          { type: 'mrkdwn', text: `*Flake rate delta:*\n${deltaStr}` },
          { type: 'mrkdwn', text: `*Generated:*\n${report.generatedAt}` },
        ],
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Top ${Math.min(5, report.items.length)} tests:*\n${topItems || 'None'}`,
        },
      },
      { type: 'divider' },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'Full report written to `./reports/`. Review fix recommendations before next sprint planning.',
          },
        ],
      },
    ],
  });
}

// ─── Jira ────────────────────────────────────────────────────

export async function createJiraTickets(report: TriageReport): Promise<void> {
  const base = process.env.JIRA_BASE_URL;
  const email = process.env.JIRA_EMAIL;
  const token = process.env.JIRA_API_TOKEN;
  const project = process.env.JIRA_PROJECT_KEY ?? 'QA';

  if (!base || !email || !token) return; // no-op if not configured

  const auth = Buffer.from(`${email}:${token}`).toString('base64');

  const criticalItems = report.items.filter(
    (i) => i.rca.severity === 'CRITICAL' && i.rca.confidence !== 'LOW'
    // CRITICAL + LOW confidence = human review required — skip auto-creation
  );

  for (const item of criticalItems) {
    // Dedup: check if an open ticket already exists for this testId
    const existingKey = await findExistingJiraTicket(base, auth, project, item.record.testId);
    if (existingKey) {
      console.log(`[jira] Skipping duplicate — ticket ${existingKey} already open for ${item.record.testId}`);
      continue;
    }

    await createJiraTicket(base, auth, project, item);
  }
}

async function findExistingJiraTicket(
  base: string,
  auth: string,
  project: string,
  testId: string
): Promise<string | null> {
  try {
    const jql = encodeURIComponent(
      `project = "${project}" AND labels = "flaky-test" AND summary ~ "${testId}" AND statusCategory != Done`
    );
    const { data } = await axios.get(`${base}/rest/api/3/search?jql=${jql}&maxResults=1`, {
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    });
    return data.issues?.[0]?.key ?? null;
  } catch {
    return null;
  }
}

async function createJiraTicket(
  base: string,
  auth: string,
  project: string,
  item: TriageItem
): Promise<void> {
  const { record: r, rca: c } = item;

  const body = {
    fields: {
      project: { key: project },
      summary: `[FLAKY] ${r.testName}`,
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: [
                  `Test ID: ${r.testId}`,
                  `Suite: ${r.suiteName}`,
                  `File: ${r.filePath ?? 'unknown'}`,
                  `Flake rate: ${(r.flakeRate * 100).toFixed(1)}% (${r.failureCount}/${r.totalRuns} runs)`,
                  `Trend: ${r.trend}`,
                  '',
                  `Category: ${c.category}`,
                  `Confidence: ${c.confidence}`,
                  `Severity: ${c.severity} (score: ${c.severityScore.toFixed(1)})`,
                  '',
                  'Evidence:',
                  c.evidence,
                  '',
                  'Fix Recommendation:',
                  c.fixRecommendation,
                  '',
                  `Expected Impact: ${c.expectedImpact}`,
                  `Effort: ${c.fixEffort}`,
                ].join('\n'),
              },
            ],
          },
        ],
      },
      issuetype: { name: 'Bug' },
      labels: ['flaky-test', c.category.toLowerCase().replace('_', '-')],
      priority: { name: c.severity === 'CRITICAL' ? 'Highest' : 'High' },
    },
  };

  try {
    const { data } = await axios.post(`${base}/rest/api/3/issue`, body, {
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    });
    console.log(`[jira] Created ticket ${data.key} for ${r.testId}`);
  } catch (err: any) {
    console.error(`[jira] Failed to create ticket for ${r.testId}: ${err.message}`);
  }
}

// ─── File output ─────────────────────────────────────────────

export function writeReportFiles(report: TriageReport): void {
  const dir = process.env.REPORT_OUTPUT_DIR ?? './reports';
  fs.mkdirSync(dir, { recursive: true });

  const ts = report.generatedAt.replace(/[:.]/g, '-');
  const mdPath = path.join(dir, `triage-${ts}.md`);
  const jsonPath = path.join(dir, `triage-${ts}.json`);

  fs.writeFileSync(mdPath, report.summaryMarkdown, 'utf-8');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf-8');

  console.log(`[deliver] Reports written:\n  ${mdPath}\n  ${jsonPath}`);
}

// ─── GitHub PR comment ───────────────────────────────────────

export async function postGitHubPRComment(
  repoSlug: string,
  prNumber: number,
  report: TriageReport
): Promise<void> {
  const token = process.env.GITHUB_PR_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!token) return;

  const newlyFlaky = report.items.filter((i) => i.record.trend === 'WORSENING').slice(0, 10);
  if (!newlyFlaky.length) return;

  const body = [
    '## Flaky Test Triage',
    '',
    `Detected **${report.totalFlakyTests}** flaky tests. **${report.criticalCount}** are CRITICAL severity.`,
    '',
    '| Test | Category | Severity | Effort |',
    '|------|----------|----------|--------|',
    ...newlyFlaky.map(
      (x) =>
        `| \`${x.record.testName}\` | ${x.rca.category} | **${x.rca.severity}** | ${x.rca.fixEffort} |`
    ),
    '',
    '_Full triage report available in CI artifacts._',
  ].join('\n');

  try {
    await axios.post(
      `https://api.github.com/repos/${repoSlug}/issues/${prNumber}/comments`,
      { body },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      }
    );
    console.log(`[deliver] Posted PR comment to ${repoSlug}#${prNumber}`);
  } catch (err: any) {
    console.error(`[deliver] PR comment failed: ${err.message}`);
  }
}

// ─── Coordinator ─────────────────────────────────────────────

export async function deliverReport(
  report: TriageReport,
  options: { slack?: boolean; jira?: boolean; files?: boolean } = {}
): Promise<void> {
  const { slack = true, jira = true, files = true } = options;

  if (files) writeReportFiles(report);
  if (slack) await sendToSlack(report);
  if (jira) await createJiraTickets(report);
}
