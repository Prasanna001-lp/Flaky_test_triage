// src/cli.ts
// Entry point — one-shot | daemon | webhook modes
// Always import dotenv first

import 'dotenv/config';
import fs from 'fs';
import http from 'http';
import { program } from 'commander';
import { initDB, computeFlakyRecords, recordTestRun } from './flakinessDetector';
import { initTrendStore, recordSnapshots } from './trendStore';
import { buildRCAPrompt, clearPromptCache } from './promptBuilder';
import { runRCA, runRCABatch } from './inference';
import { runMockRCABatch } from './mockInference';
import { parseRCA } from './rcaParser';
import { assembleReport } from './reportAssembler';
import { deliverReport } from './deliveryAdapters';
import { FlakyRecord, TriageItem } from './types';
import { normalise } from './logNormaliser';
import { createCIConnector } from './ciConnector';

// Auto-enable mock mode if no Bedrock bearer token is set
const isMockMode = !process.env.AWS_BEARER_TOKEN_BEDROCK ||
  process.env.MOCK === 'true';

program
  .name('flaky-triage')
  .description('Flaky Test Triage Assistant — powered by Claude Code')
  .version('1.0.0');

// ─── analyse: one-shot analysis from a flaky list JSON file ──

program
  .command('analyse')
  .description('Analyse a flaky test list and produce a triage report')
  .option('-f, --file <path>', 'Path to flaky list JSON (array of FlakyRecord)')
  .option('--no-slack', 'Skip Slack delivery')
  .option('--no-jira', 'Skip Jira ticket creation')
  .option('--no-files', 'Skip writing report files')
  .option('--mock', 'Use mock RCA responses (no API key required)')
  .action(async (opts) => {
    initDB();
    initTrendStore();

    const filePath = opts.file;
    if (!filePath || !fs.existsSync(filePath)) {
      console.error(`[triage] File not found: ${filePath}`);
      process.exit(1);
    }

    const records: FlakyRecord[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const useMock = opts.mock || isMockMode;

    if (useMock) {
      console.log('[triage] Running in MOCK mode — no API key required');
    }
    console.log(`[triage] Analysing ${records.length} flaky tests...`);

    const pairs = await runAnalysis(records, useMock);
    const report = assembleReport(pairs);

    await deliverReport(report, {
      slack: opts.slack !== false,
      jira: opts.jira !== false,
      files: opts.files !== false,
    });

    console.log(
      `\n[triage] Done — CRITICAL: ${report.criticalCount} / Total: ${report.totalFlakyTests}`
    );
  });

// ─── daemon: poll DB on interval and re-triage ───────────────

program
  .command('daemon')
  .description('Persistent daemon — re-triages flaky tests every N minutes')
  .action(async () => {
    initDB();
    initTrendStore();

    const intervalMs = +(process.env.DAEMON_INTERVAL_MINUTES ?? 30) * 60_000;
    console.log(`[daemon] Starting — polling every ${intervalMs / 60_000} min`);

    const run = async () => {
      try {
        clearPromptCache(); // reload prompts on each cycle

        const records = computeFlakyRecords();
        if (!records.length) {
          console.log('[daemon] No flaky tests found in current window');
          return;
        }

        console.log(`[daemon] Triaging ${records.length} flaky tests...`);
        const pairs = await runAnalysis(records);
        const report = assembleReport(pairs);

        await deliverReport(report);

        console.log(
          `[daemon] Cycle complete — CRITICAL: ${report.criticalCount} / Total: ${report.totalFlakyTests}`
        );
      } catch (err: any) {
        console.error(`[daemon] Error during triage cycle: ${err.message}`);
      }
    };

    await run();
    setInterval(run, intervalMs);
  });

// ─── ingest: record test run results into SQLite ─────────────

program
  .command('ingest')
  .description('Record test results from JUnit XML or Jest JSON into the database')
  .requiredOption('-f, --file <path>', 'Path to JUnit XML or Jest JSON results file')
  .option('--run-id <id>', 'CI run identifier', `manual-${Date.now()}`)
  .option('--platform <platform>', 'CI platform', process.env.CI_PLATFORM ?? 'github')
  .action(async (opts) => {
    initDB();

    const content = fs.readFileSync(opts.file, 'utf-8');
    const results = await normalise(content);

    if (!results.length) {
      console.error('[ingest] No test results parsed — check file format (JUnit XML or Jest JSON)');
      process.exit(1);
    }

    for (const r of results) {
      recordTestRun({
        test_id: r.testId,
        test_name: r.testName,
        suite_name: r.suiteName,
        file_path: r.filePath,
        passed: r.passed ? 1 : 0,
        run_id: opts.runId,
        ci_platform: opts.platform,
        log_window: r.logWindow,
        stack_trace: r.stackTrace,
      });
    }

    console.log(`[ingest] Recorded ${results.length} test results from run ${opts.runId}`);
  });

// ─── webhook: production HTTP server ─────────────────────────

program
  .command('webhook')
  .description('Run as a webhook server — CI posts to /webhook/ci-run-complete')
  .action(() => {
    initDB();
    initTrendStore();

    const port = +(process.env.WEBHOOK_PORT ?? 4000);

    const server = http.createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', ts: new Date().toISOString() }));
        return;
      }

      if (req.method === 'POST' && req.url === '/webhook/ci-run-complete') {
        // Acknowledge immediately — process async
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true }));

        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', async () => {
          try {
            const payload = JSON.parse(body);
            await handleWebhookPayload(payload);
          } catch (err: any) {
            console.error(`[webhook] Error processing payload: ${err.message}`);
          }
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(port, () => {
      console.log(`[webhook] Server listening on port ${port}`);
      console.log(`[webhook] POST to http://localhost:${port}/webhook/ci-run-complete`);
    });
  });

// ─── Shared analysis pipeline ────────────────────────────────

async function runAnalysis(records: FlakyRecord[], mock = false): Promise<TriageItem[]> {
  let rawResults: string[];

  if (mock) {
    rawResults = await runMockRCABatch(records);
  } else {
    rawResults = await runRCABatch(
      records,
      async (record) => {
        const { system, user } = buildRCAPrompt(record);
        return runRCA(system, user, record);
      }
    );
  }

  process.stderr.write('\n');

  return records.map((record, i) => ({
    record,
    rca: parseRCA(record.testId, rawResults[i], record.flakeRate),
  }));
}

async function handleWebhookPayload(payload: any): Promise<void> {
  const { platform, repo, runId } = payload;
  if (!platform || !repo) {
    console.warn('[webhook] Missing platform or repo in payload');
    return;
  }

  try {
    const connector = createCIConnector(platform);
    const ciRun = runId
      ? await connector.getRunById(repo, runId)
      : await connector.getLatestRun(repo);

    // Record all test results into SQLite
    for (const result of ciRun.testResults) {
      recordTestRun({
        test_id: result.testId,
        test_name: result.testName,
        suite_name: result.suiteName,
        file_path: result.filePath,
        passed: result.passed ? 1 : 0,
        run_id: ciRun.runId,
        ci_platform: ciRun.platform,
        log_window: result.logWindow,
        stack_trace: result.stackTrace,
      });
    }

    // Compute flaky records and triage
    const records = computeFlakyRecords();
    if (!records.length) {
      console.log(`[webhook] No flaky tests detected for run ${ciRun.runId}`);
      return;
    }

    const pairs = await runAnalysis(records);
    const report = assembleReport(pairs);
    await deliverReport(report);

    console.log(`[webhook] Run ${ciRun.runId} triaged — ${report.totalFlakyTests} flaky tests`);
  } catch (err: any) {
    console.error(`[webhook] Failed to process CI run: ${err.message}`);
  }
}

program.parse(process.argv);
