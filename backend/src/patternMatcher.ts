// src/patternMatcher.ts
// Fast rule-based pre-classification — runs before Claude to provide a category hint

import { PatternMatchResult, PatternRule, RootCauseCategory } from './types';
import patternsRaw from '../rules/patterns.json';

const patterns = patternsRaw as PatternRule[];

const VALID_CATEGORIES: RootCauseCategory[] = [
  'TIMING_ASYNC', 'SHARED_STATE', 'EXTERNAL_DEPENDENCY', 'RESOURCE_CONTENTION',
  'DATE_TIME', 'ENVIRONMENT_DRIFT', 'TEST_ORDERING', 'MEMORY_GC', 'UNKNOWN',
];

// Minimum score required to use the hint — below this, return UNKNOWN
const MIN_HINT_SCORE = 2.5;

export function preClassify(logText: string): PatternMatchResult {
  const text = logText.toLowerCase();
  const categoryScores: Record<string, number> = {};
  const matchedPatterns: string[] = [];

  for (const rule of patterns) {
    if (!VALID_CATEGORIES.includes(rule.category)) continue;

    for (const pat of rule.patterns) {
      if (text.includes(pat.toLowerCase())) {
        categoryScores[rule.category] = (categoryScores[rule.category] ?? 0) + rule.weight;
        if (!matchedPatterns.includes(pat)) matchedPatterns.push(pat);
      }
    }
  }

  const sorted = Object.entries(categoryScores).sort(([, a], [, b]) => b - a);

  if (!sorted.length || sorted[0][1] < MIN_HINT_SCORE) {
    return { category: 'UNKNOWN', matchedPatterns: [], confidence: 'LOW', score: 0 };
  }

  const [topCategory, topScore] = sorted[0];
  const confidence = topScore >= 3 ? 'HIGH' : topScore >= 1.5 ? 'MEDIUM' : 'LOW';

  return {
    category: topCategory as RootCauseCategory,
    matchedPatterns,
    confidence,
    score: topScore,
  };
}
