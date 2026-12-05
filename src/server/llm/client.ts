import 'server-only';
import type { z } from 'zod';
import { env } from '../env';
import { withAdmin } from '../db/client';
import { LimitError, UpstreamError } from '../action-result';
import { extractJson } from '@/lib/json';

/**
 * Provider-agnostic LLM client.
 * - Tiered model chains ("smart" for writing, "fast" for extraction), tried in order.
 * - One overall deadline shared by every attempt (AbortSignal), so a request can never outlive its budget.
 * - JSON responses are validated with zod; a schema failure falls through to the next model.
 * - Every attempt is logged to `llm_calls` (tokens, latency, outcome).
 * - Per-user daily call budget enforced from that log.
 */

export type Tier = 'smart' | 'fast';

interface ModelRef {
  provider: 'groq' | 'gemini';
  model: string;
}

const DEFAULT_CHAINS: Record<Tier, ModelRef[]> = {
  smart: [
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'groq', model: 'qwen/qwen3.8-27b' },
    { provider: 'gemini', model: 'gemini-2.5-flash' },
  ],
  fast: [
    { provider: 'groq', model: 'openai/gpt-oss-20b' },
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'gemini', model: 'gemini-2.5-flash' },
  ],
};

const DAILY_CALL_LIMIT = Number(process.env.LLM_DAILY_CALL_LIMIT || 80);
const DEFAULT_DEADLINE_MS = 25_000;

function chainFor(tier: Tier): ModelRef[] {
  const override = process.env[tier === 'smart' ? 'LLM_SMART_MODELS' : 'LLM_FAST_MODELS'];
  const chain = override
    ? override.split(',').map((s) => {
        const [provider, ...rest] = s.trim().split(':');
        return { provider: provider as ModelRef['provider'], model: rest.join(':') };
      })
    : DEFAULT_CHAINS[tier];
  return chain.filter((m) => (m.provider === 'groq' ? env.groqKey() : env.geminiKey()));
}

export function isLlmConfigured(): boolean {
  return chainFor('fast').length > 0;
}

interface CallOptions {
  purpose: string;
  userId: string | null;
  system: string;
  prompt: string;
  tier?: Tier;
  temperature?: number;
  maxTokens?: number;
  deadlineMs?: number;
}

interface RawResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

async function callGroq(m: ModelRef, o: CallOptions, json: boolean, signal: AbortSignal): Promise<RawResult> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${env.groqKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: m.model,
      messages: [
        { role: 'system', content: o.system },
        { role: 'user', content: o.prompt },
      ],
      temperature: o.temperature ?? 0.4,
      max_completion_tokens: o.maxTokens ?? 1200,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      ...(m.model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : {}),
    }),
  });
  if (!res.ok) throw new Error(`groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as {
    choices: { message: { content: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    text: data.choices[0]?.message.content ?? '',
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

async function callGemini(m: ModelRef, o: CallOptions, json: boolean, signal: AbortSignal): Promise<RawResult> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m.model}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'x-goog-api-key': env.geminiKey() ?? '', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: o.system }] },
      contents: [{ role: 'user', parts: [{ text: o.prompt }] }],
      generationConfig: {
        temperature: o.temperature ?? 0.4,
        maxOutputTokens: o.maxTokens ?? 1200,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
    }),
  });
  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  return {
    text: data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '',
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
  };
}

async function logCall(row: {
  user_id: string | null;
  purpose: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  ok: boolean;
  error: string | null;
}) {
  try {
    await withAdmin((sql) =>
      sql.run(
        `insert into llm_calls (user_id, purpose, provider, model, input_tokens, output_tokens, latency_ms, ok, error)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [row.user_id, row.purpose, row.provider, row.model, row.input_tokens, row.output_tokens, row.latency_ms, row.ok, row.error],
      ),
    );
  } catch (err) {
    console.error('[llm] failed to log call', err);
  }
}

async function enforceBudget(userId: string | null) {
  if (!userId) return;
  const row = await withAdmin((sql) =>
    sql.one<{ n: number }>(
      `select count(*)::int as n from llm_calls where user_id = $1 and created_at > now() - interval '24 hours'`,
      [userId],
    ),
  );
  if ((row?.n ?? 0) >= DAILY_CALL_LIMIT) {
    throw new LimitError(`You've reached today's limit of ${DAILY_CALL_LIMIT} AI requests. It resets within 24 hours.`);
  }
}

async function run<T>(o: CallOptions, json: boolean, accept: (text: string) => T): Promise<T> {
  const chain = chainFor(o.tier ?? 'smart');
  if (chain.length === 0) {
    throw new UpstreamError('No AI provider is configured. Add GROQ_API_KEY or GEMINI_API_KEY to the server environment.');
  }
  await enforceBudget(o.userId);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), o.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const failures: string[] = [];
  try {
    // Each model gets one retry when its answer arrives but is malformed (bad JSON or wrong shape);
    // network and HTTP errors go straight to the next model.
    const attempts = chain.flatMap((m) => [{ m, retry: false }, { m, retry: true }]);
    let lastWasMalformed = false;
    for (const { m, retry } of attempts) {
      if (controller.signal.aborted) break;
      if (retry && !lastWasMalformed) continue;
      lastWasMalformed = false;
      const started = Date.now();
      const call = retry
        ? { ...o, prompt: `${o.prompt}\n\nYour previous answer was not in the required format. Return exactly one JSON object with the requested fields. No array, no prose.` }
        : o;
      try {
        let raw;
        try {
          raw = m.provider === 'groq' ? await callGroq(m, call, json, controller.signal) : await callGemini(m, call, json, controller.signal);
        } catch (httpErr) {
          throw Object.assign(httpErr instanceof Error ? httpErr : new Error(String(httpErr)), { transport: true });
        }
        const value = accept(raw.text);
        await logCall({
          user_id: o.userId, purpose: o.purpose, provider: m.provider, model: m.model,
          input_tokens: raw.inputTokens, output_tokens: raw.outputTokens,
          latency_ms: Date.now() - started, ok: true, error: null,
        });
        return value;
      } catch (err) {
        const message = controller.signal.aborted ? 'deadline exceeded' : err instanceof Error ? err.message : String(err);
        lastWasMalformed = !controller.signal.aborted && !(err as { transport?: boolean }).transport;
        failures.push(`${m.model}${retry ? ' (retry)' : ''}: ${message}`);
        await logCall({
          user_id: o.userId, purpose: o.purpose, provider: m.provider, model: m.model,
          input_tokens: 0, output_tokens: 0, latency_ms: Date.now() - started, ok: false, error: message.slice(0, 500),
        });
      }
    }
  } finally {
    clearTimeout(timer);
  }
  console.error(`[llm] ${o.purpose} failed`, failures);
  throw new UpstreamError('The AI service did not respond in time. Please try again.');
}

export function generateJson<S extends z.ZodTypeAny>(o: CallOptions & { schema: S }): Promise<z.infer<S>> {
  return run(o, true, (text) => parseWithSchema(o.schema, extractJson(text)));
}

/**
 * Validates model JSON. Models sometimes wrap the requested object in an array (`[{...}]`,
 * occasionally with extra items); use the first item that matches rather than failing the request.
 */
export function parseWithSchema<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const direct = schema.safeParse(value);
  if (direct.success) return direct.data;
  if (Array.isArray(value)) {
    for (const item of value) {
      const unwrapped = schema.safeParse(item);
      if (unwrapped.success) return unwrapped.data;
    }
  }
  throw direct.error;
}

export function generateText(o: CallOptions): Promise<string> {
  return run(o, false, (text) => {
    const t = text.trim();
    if (!t) throw new Error('empty response');
    return t;
  });
}
