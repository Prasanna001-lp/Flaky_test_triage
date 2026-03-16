// src/promptBuilder.ts
// Assembles system + user prompt per flaky test
// Prompt files are loaded at runtime from prompts/ — not bundled

import fs from 'fs';
import path from 'path';
import { FlakyRecord } from './types';
import { preClassify } from './patternMatcher';
import { extractLogContext, formatLogSections } from './logContextExtractor';

// Cache prompt file contents after first load
const promptCache: Record<string, string> = {};

function loadPrompt(filename: string): string {
  if (promptCache[filename]) return promptCache[filename];
  const filePath = path.join(process.cwd(), 'prompts', filename);
  try {
    promptCache[filename] = fs.readFileSync(filePath, 'utf-8');
  } catch {
    console.warn(`[promptBuilder] Could not load ${filePath} — using empty string`);
    promptCache[filename] = '';
  }
  return promptCache[filename];
}

export function buildRCAPrompt(record: FlakyRecord): { system: string; user: string } {
  const systemParts = [
    loadPrompt('system.md'),
    loadPrompt('rca_strategy.md'),
    loadPrompt('fix_strategy.md'),
  ].filter(Boolean);

  const system = systemParts.join('\n\n---\n\n');

  // Extract log context and run pattern pre-classification
  const context = extractLogContext(record);
  const combinedLog = record.recentLogs.join('\n');
  const hint = preClassify(combinedLog);

  const logSection = formatLogSections(context);

  // Build user message — injects all available context for Claude
  const userLines = [
    `TEST: ${record.testName}`,
    `SUITE: ${record.suiteName}`,
    `FILE: ${record.filePath ?? 'unknown'}`,
    `FLAKE_RATE: ${(record.flakeRate * 100).toFixed(1)}%`,
    `RUNS/FAILS: ${record.totalRuns} / ${record.failureCount}`,
    `TREND: ${record.trend}`,
    `FIRST_SEEN: ${record.firstSeenAt}`,
    `LAST_FAILED: ${record.lastFailedAt}`,
    '',
    `PRE_CLASSIFICATION: ${hint.category} (confidence: ${hint.confidence}, score: ${hint.score.toFixed(1)})`,
    `MATCHED_PATTERNS: ${hint.matchedPatterns.join(', ') || 'none'}`,
    '',
    hint.category !== 'UNKNOWN'
      ? `HINT: Pre-classification suggests ${hint.category}. Override this if log evidence points elsewhere — explain your reasoning in EVIDENCE.`
      : 'HINT: No strong pattern match found. Determine category from log evidence only.',
    '',
    '=== LOG CONTEXT (last 3 failures) ===',
    logSection || '(no log windows available)',
  ];

  return { system, user: userLines.join('\n') };
}

// Clear the cache (useful in daemon mode when prompts may be updated)
export function clearPromptCache(): void {
  Object.keys(promptCache).forEach((k) => delete promptCache[k]);
}
