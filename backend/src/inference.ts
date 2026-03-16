// src/inference.ts
// Claude SDK streaming wrapper + controlled-concurrency batch processor

import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import { FlakyRecord } from './types';

const bearerToken = process.env.AWS_BEARER_TOKEN_BEDROCK;
if (!bearerToken) {
  throw new Error('Missing required env var: AWS_BEARER_TOKEN_BEDROCK');
}

// AWS Bedrock short-term bearer token auth:
// skipAuth disables SigV4 signing; Authorization header carries the pre-signed bearer token.
const client = new AnthropicBedrock({
  awsRegion: process.env.AWS_REGION ?? 'us-east-1',
  skipAuth: true,
  defaultHeaders: {
    Authorization: `Bearer ${bearerToken}`,
  },
});

function resolveModel(record?: FlakyRecord): string {
  // BEDROCK_MODEL_ID takes precedence (set in .env for the bearer token flow)
  const envModel =
    process.env.BEDROCK_MODEL_ID ??
    process.env.TRIAGE_MODEL ??
    'us.anthropic.claude-opus-4-5-20251101-v1:0';

  // Use haiku for non-critical stable tests to reduce cost
  // Reserve opus for WORSENING trend or explicitly set model
  if (
    record &&
    record.trend !== 'WORSENING' &&
    record.flakeRate < 0.5 &&
    process.env.BEDROCK_MODEL_ID === undefined &&
    process.env.TRIAGE_MODEL === undefined
  ) {
    return 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
  }

  return envModel;
}

export async function runRCA(
  system: string,
  user: string,
  record?: FlakyRecord
): Promise<string> {
  const model = resolveModel(record);
  const maxTokens = +(process.env.TRIAGE_MAX_TOKENS ?? 4000);

  let raw = '';
  process.stderr.write('.');

  const stream = await client.messages.stream({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
  });

  for await (const chunk of stream) {
    if (
      chunk.type === 'content_block_delta' &&
      chunk.delta.type === 'text_delta'
    ) {
      raw += chunk.delta.text;
    }
  }

  const finalMsg = await stream.finalMessage();
  if (finalMsg.stop_reason === 'max_tokens') {
    console.warn(
      `\n[inference] Token budget hit for model ${model} — increase TRIAGE_MAX_TOKENS (current: ${maxTokens})`
    );
  }

  return raw;
}

// Controlled-concurrency batch processor
// Never call runRCA in an unbounded Promise.all() — always use this
export async function runRCABatch<T>(
  items: T[],
  fn: (item: T) => Promise<string>,
  concurrency?: number
): Promise<string[]> {
  const limit = concurrency ?? +(process.env.BATCH_CONCURRENCY ?? 3);
  const results: string[] = new Array(items.length);

  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    const batchResults = await Promise.all(batch.map(fn));
    for (let j = 0; j < batchResults.length; j++) {
      results[i + j] = batchResults[j];
    }
  }

  return results;
}
