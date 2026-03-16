// src/logNormaliser.ts
// Parses raw CI logs + JUnit XML → NormalisedTestResult[]

import { parseStringPromise } from 'xml2js';
import { NormalisedTestResult } from './types';

// ─── JUnit XML ───────────────────────────────────────────────

interface JUnitTestCase {
  $: { name: string; classname?: string; time?: string; file?: string };
  failure?: Array<{ _: string; $: { message?: string; type?: string } }>;
  error?: Array<{ _: string; $: { message?: string } }>;
  'system-out'?: string[];
}

interface JUnitTestSuite {
  $: { name: string; tests?: string; failures?: string; errors?: string };
  testcase?: JUnitTestCase[];
  testsuite?: JUnitTestSuite[];
}

interface JUnitRoot {
  testsuites?: { testsuite?: JUnitTestSuite[] };
  testsuite?: JUnitTestSuite;
}

export async function normaliseJUnitXML(xmlContent: string): Promise<NormalisedTestResult[]> {
  const parsed = (await parseStringPromise(xmlContent, { explicitArray: true })) as JUnitRoot;
  const results: NormalisedTestResult[] = [];

  const suites: JUnitTestSuite[] = [];

  if (parsed.testsuites?.testsuite) {
    suites.push(...parsed.testsuites.testsuite);
  } else if (parsed.testsuite) {
    suites.push(parsed.testsuite);
  }

  function processSuite(suite: JUnitTestSuite): void {
    const suiteName = suite.$.name ?? 'Unknown Suite';

    for (const tc of suite.testcase ?? []) {
      const failed = !!(tc.failure?.length || tc.error?.length);
      const rawLog = tc.failure?.[0]?._ ?? tc.error?.[0]?._ ?? tc['system-out']?.[0] ?? '';
      const stackTrace = extractStackTrace(rawLog);

      results.push({
        testId: buildTestId(suiteName, tc.$.name),
        testName: tc.$.name,
        suiteName,
        filePath: tc.$.file ?? '',
        passed: !failed,
        duration: parseFloat(tc.$.time ?? '0') * 1000,
        logWindow: rawLog.slice(0, 1200),
        stackTrace,
      });
    }

    // Recurse into nested suites
    for (const nested of suite.testsuite ?? []) {
      processSuite(nested);
    }
  }

  for (const suite of suites) {
    processSuite(suite);
  }

  return results;
}

// ─── Jest JSON ───────────────────────────────────────────────

interface JestTestResult {
  testFilePath: string;
  testResults: Array<{
    ancestorTitles: string[];
    title: string;
    status: 'passed' | 'failed' | 'pending' | 'skipped';
    duration: number | null;
    failureMessages: string[];
  }>;
}

interface JestOutput {
  testResults: JestTestResult[];
}

export function normaliseJestJSON(json: string): NormalisedTestResult[] {
  const parsed: JestOutput = JSON.parse(json);
  const results: NormalisedTestResult[] = [];

  for (const fileResult of parsed.testResults ?? []) {
    const filePath = fileResult.testFilePath;

    for (const tc of fileResult.testResults ?? []) {
      const suiteName = tc.ancestorTitles.join(' > ') || filePath;
      const passed = tc.status === 'passed';
      const rawLog = tc.failureMessages.join('\n');

      results.push({
        testId: buildTestId(suiteName, tc.title),
        testName: tc.title,
        suiteName,
        filePath,
        passed,
        duration: tc.duration ?? 0,
        logWindow: rawLog.slice(0, 1200),
        stackTrace: extractStackTrace(rawLog),
      });
    }
  }

  return results;
}

// ─── Auto-detect and normalise ───────────────────────────────

export async function normalise(content: string): Promise<NormalisedTestResult[]> {
  const trimmed = content.trimStart();
  if (trimmed.startsWith('<')) {
    return normaliseJUnitXML(content);
  }
  try {
    const parsed = JSON.parse(content);
    if (parsed.testResults) return normaliseJestJSON(content);
  } catch {
    // not JSON — fall through
  }
  // Raw log: return empty (logs are ingested via logContextExtractor)
  return [];
}

// ─── Helpers ─────────────────────────────────────────────────

function buildTestId(suiteName: string, testName: string): string {
  return `${suiteName}::${testName}`
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9:_-]/g, '');
}

function extractStackTrace(log: string): string {
  const lines = log.split('\n');
  const stackStart = lines.findIndex(
    (l) => l.trim().startsWith('at ') || l.includes('Error:') || l.includes('Exception:')
  );
  if (stackStart === -1) return '';
  return lines.slice(stackStart, stackStart + 20).join('\n');
}
