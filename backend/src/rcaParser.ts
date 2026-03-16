// src/rcaParser.ts
// Parses structured fields from Claude's ## RCA / ## FIX response
// Keyed to the exact format defined in prompts/system.md — keep in sync

import {
  RCAResult,
  RootCauseCategory,
  SeverityLevel,
  FixEffort,
} from './types';

const VALID_CATEGORIES: RootCauseCategory[] = [
  'TIMING_ASYNC', 'SHARED_STATE', 'EXTERNAL_DEPENDENCY', 'RESOURCE_CONTENTION',
  'DATE_TIME', 'ENVIRONMENT_DRIFT', 'TEST_ORDERING', 'MEMORY_GC', 'UNKNOWN',
];
const VALID_SEVERITIES: SeverityLevel[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const VALID_EFFORTS: FixEffort[] = ['S', 'M', 'L', 'XL'];
const VALID_CONFIDENCES = ['HIGH', 'MEDIUM', 'LOW'] as const;

// ─── Field extraction helpers ────────────────────────────────

function extractField(text: string, key: string): string {
  // Matches: KEY:\n  value\n  continued or KEY: single-line value
  const pattern = new RegExp(
    `${key}:\\s*([^\\n]+(?:\\n(?!\\s*[A-Z_]+:)[^\\n]*)*)`,
    'i'
  );
  const match = text.match(pattern);
  return match ? match[1].trim() : '';
}

function extractList(text: string, key: string): string[] {
  const block = extractField(text, key);
  return block
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);
}

// ─── Main parser ─────────────────────────────────────────────

export function parseRCA(testId: string, raw: string, flakeRate: number): RCAResult {
  if (!raw.includes('## RCA') || !raw.includes('## FIX')) {
    console.warn(`[rcaParser] Missing ## RCA or ## FIX section for ${testId}`);
    return fallbackResult(testId, flakeRate);
  }

  const rcaSection = raw.match(/## RCA([\s\S]*?)(?=## FIX|$)/i)?.[1] ?? '';
  const fixSection = raw.match(/## FIX([\s\S]*)$/i)?.[1] ?? '';

  // Parse RCA section
  const rawCategory = extractField(rcaSection, 'CATEGORY').toUpperCase();
  const category: RootCauseCategory = VALID_CATEGORIES.includes(rawCategory as RootCauseCategory)
    ? (rawCategory as RootCauseCategory)
    : 'UNKNOWN';

  const rawConf = extractField(rcaSection, 'CONFIDENCE').toUpperCase();
  const confidence = VALID_CONFIDENCES.includes(rawConf as any)
    ? (rawConf as 'HIGH' | 'MEDIUM' | 'LOW')
    : 'LOW';

  const evidence = extractField(rcaSection, 'EVIDENCE');
  const triggerConditions = extractList(rcaSection, 'TRIGGER_CONDITIONS');

  // Parse FIX section
  const rawEffort = extractField(fixSection, 'EFFORT').toUpperCase();
  const fixEffort: FixEffort = VALID_EFFORTS.includes(rawEffort as FixEffort)
    ? (rawEffort as FixEffort)
    : 'M';

  const rawSeverity = extractField(fixSection, 'SEVERITY').toUpperCase();
  // Handle "SEVERITY:" and "SEVERITY_SCORE:" — extract just the level
  const severityValue = rawSeverity.split(/\s/)[0].replace(':', '');
  const severity: SeverityLevel = VALID_SEVERITIES.includes(severityValue as SeverityLevel)
    ? (severityValue as SeverityLevel)
    : 'MEDIUM';

  const rawScore = parseFloat(extractField(fixSection, 'SEVERITY_SCORE'));
  const severityScore = isNaN(rawScore) ? flakeRate * 100 : rawScore;

  const fixRecommendation = extractField(fixSection, 'RECOMMENDATION');
  const expectedImpact = extractField(fixSection, 'EXPECTED_IMPACT');

  // Quality checks — log warnings but don't throw
  validateQuality(testId, { evidence, fixRecommendation, severity, confidence });

  return {
    testId,
    category,
    confidence,
    evidence,
    triggerConditions,
    fixRecommendation,
    fixEffort,
    expectedImpact,
    severity,
    severityScore,
  };
}

// ─── Quality validation ──────────────────────────────────────

const GENERIC_PHRASES = [
  'add error handling',
  'improve your code',
  'consider using',
];

function validateQuality(
  testId: string,
  fields: { evidence: string; fixRecommendation: string; severity: SeverityLevel; confidence: string }
): void {
  if (!fields.evidence) {
    console.warn(`[rcaParser][${testId}] EVIDENCE is empty — prompt regression`);
  }

  for (const phrase of GENERIC_PHRASES) {
    if (fields.fixRecommendation.toLowerCase().includes(phrase)) {
      console.warn(`[rcaParser][${testId}] Generic advice in RECOMMENDATION: "${phrase}"`);
    }
  }

  if (!fields.fixRecommendation) {
    console.warn(`[rcaParser][${testId}] RECOMMENDATION is empty`);
  }

  if (fields.severity === 'CRITICAL' && fields.confidence === 'LOW') {
    console.warn(
      `[rcaParser][${testId}] SEVERITY=CRITICAL with CONFIDENCE=LOW — flagged for human review, skipping Jira auto-creation`
    );
  }
}

// ─── Fallback for unparseable responses ──────────────────────

function fallbackResult(testId: string, flakeRate: number): RCAResult {
  return {
    testId,
    category: 'UNKNOWN',
    confidence: 'LOW',
    evidence: 'Could not parse Claude response — missing ## RCA or ## FIX section',
    triggerConditions: [],
    fixRecommendation: 'Manual review required — RCA parsing failed',
    fixEffort: 'M',
    expectedImpact: 'Unknown',
    severity: 'MEDIUM',
    severityScore: flakeRate * 100,
  };
}
