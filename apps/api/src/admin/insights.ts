import { z } from 'zod';
import type { Evidence, Insight } from '@zephyr/shared';
import { env } from '../config/env.js';
import { fetchJson } from '../util/http.js';
import { logger } from '../util/logger.js';
import { getStore, type InsightRow } from '../db/store.js';
import { countLlmCall, llmBudgetLeft } from '../state.js';
import { EVIDENCE_VERSION } from './evidence.js';

const DISCLAIMER = 'AI summary of computed evidence. Likely contributors, not a proven cause.';

const BodySchema = z.object({
  summary: z.string().min(10).max(600),
  contributors: z
    .array(z.object({ label: z.string().min(2).max(90), evidenceKeys: z.array(z.string()).max(4) }))
    .max(3),
  suggestions: z.array(z.string().min(4).max(160)).max(3),
});

type InsightBody = z.infer<typeof BodySchema>;

const SYSTEM_PROMPT = [
  'You write short, cautious cards for a city air-quality dashboard in Bengaluru.',
  'You may ONLY use the evidence JSON provided. Never introduce a number, road name, place or cause that is not in it.',
  'Write in plain English, sentence case, no emoji, no marketing language.',
  'Return strict JSON with keys: summary (max 60 words), contributors (max 3 objects with label and evidenceKeys), suggestions (max 3 short strings framed as hypotheses or things to check).',
  'Every evidenceKeys entry must be a key that exists in the evidence. If evidence is thin, say so in the summary and return fewer contributors.',
].join(' ');

function promptFor(evidence: Evidence): string {
  return `${SYSTEM_PROMPT}\n\nEvidence JSON:\n${JSON.stringify(
    {
      cell: evidence.cell,
      band: evidence.band,
      timeBand: evidence.timeBand,
      metrics: evidence.keys,
      scored: evidence.scored,
    },
    null,
    2,
  )}`;
}

function stripJson(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fenced?.[1]) return fenced[1].trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  return first >= 0 && last > first ? text.slice(first, last + 1) : text.trim();
}

async function callGemini(evidence: Evidence): Promise<InsightBody | null> {
  if (!env.GEMINI_API_KEY || llmBudgetLeft() <= 0) return null;
  try {
    countLlmCall();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    const response = await fetchJson<{
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    }>(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptFor(evidence) }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 512, responseMimeType: 'application/json' },
      }),
      timeoutMs: 15_000,
      retries: 1,
    });
    const text = response.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    return BodySchema.parse(JSON.parse(stripJson(text)));
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : error }, 'gemini insight failed');
    return null;
  }
}

async function callGroq(evidence: Evidence): Promise<InsightBody | null> {
  if (!env.GROQ_API_KEY || llmBudgetLeft() <= 0) return null;
  try {
    countLlmCall();
    const response = await fetchJson<{ choices?: Array<{ message?: { content?: string } }> }>(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.GROQ_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: env.GROQ_MODEL,
          temperature: 0.2,
          max_tokens: 512,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify({ metrics: evidence.keys, scored: evidence.scored }) },
          ],
        }),
        timeoutMs: 15_000,
        retries: 1,
      },
    );
    const text = response.choices?.[0]?.message?.content;
    if (!text) return null;
    return BodySchema.parse(JSON.parse(stripJson(text)));
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : error }, 'groq insight failed');
    return null;
  }
}

/** Reject an LLM answer that cites evidence it was not given. */
function validateAgainstEvidence(body: InsightBody, evidence: Evidence): InsightBody | null {
  const known = new Set(evidence.keys.map((entry) => entry.key));
  const contributors = body.contributors
    .map((contributor) => ({
      ...contributor,
      evidenceKeys: contributor.evidenceKeys.filter((key) => known.has(key)),
    }))
    .filter((contributor) => contributor.evidenceKeys.length > 0);
  if (contributors.length === 0) return null;
  return { ...body, contributors };
}

function fallbackBody(evidence: Evidence): InsightBody {
  const metric = (key: string) => evidence.keys.find((entry) => entry.key === key);
  const avg = metric('avg_pm25');
  const band = metric('band');
  const wind = metric('wind');
  const journeys = metric('journeys');
  const contributors = evidence.scored.slice(0, 3).map((entry) => ({
    label: entry.label,
    evidenceKeys: [entry.key],
  }));
  const measured =
    `${band?.value ?? 'Estimated'} conditions with about ${avg?.value ?? 'unknown'} µg/m³ average estimated PM2.5 ` +
    `across ${journeys?.value ?? 0} journeys. Wind is ${wind?.value ?? 'unknown'} m/s.`;
  const top = evidence.scored[0];
  const topReason = top ? top.reason.charAt(0).toLowerCase() + top.reason.slice(1) : '';
  const summary =
    contributors.length > 0 && top
      ? `${measured} The strongest signal is ${top.label.toLowerCase()}: ${topReason}`
      : `${measured} There is not enough local evidence to name a specific cause here, so this is the modelled average for journeys through the area rather than an explanation.`;

  return {
    summary,
    contributors,
    suggestions: [
      'Check whether the nearest monitoring station is representative before acting.',
      'Compare this cell with the same hour on a weekday and a weekend.',
      'Review transit frequency here before proposing a road intervention.',
    ],
  };
}

export interface InsightOptions {
  generate?: boolean;
}

/**
 * Insight cards. LLM first (Gemini, then Groq), deterministic template last.
 * Cached per cell per day; the dashboard never depends on the LLM.
 */
export async function getInsights(
  evidences: Evidence[],
  options: InsightOptions = {},
): Promise<{ insights: Insight[]; generated: boolean }> {
  const store = getStore();
  const existing = await store.getInsights(evidences.map((evidence) => evidence.cell));
  const today = new Date().toISOString().slice(0, 10);

  const insights: Insight[] = [];
  const toSave: InsightRow[] = [];
  let generated = false;

  for (const evidence of evidences) {
    const cached = existing.find(
      (row) => row.cell === evidence.cell && row.created_at.slice(0, 10) === today,
    );
    // Cards written by an older rule set are rebuilt rather than served stale.
    if (cached && !options.generate && cached.evidence.version === EVIDENCE_VERSION) {
      insights.push({
        cell: cached.cell,
        area: evidence.area ?? cached.evidence.area ?? null,
        created: cached.created_at,
        model: cached.model,
        status: cached.status === 'ok' ? 'ok' : 'fallback',
        summary: cached.body.summary,
        contributors: cached.body.contributors,
        caveats: evidence.caveats ?? [],
        suggestions: cached.body.suggestions,
        evidence: cached.evidence,
        disclaimer: DISCLAIMER,
      });
      continue;
    }

    let body: InsightBody | null = null;
    let modelUsed = 'deterministic';
    if (options.generate) {
      const gemini = await callGemini(evidence);
      if (gemini) {
        body = validateAgainstEvidence(gemini, evidence);
        if (body) modelUsed = env.GEMINI_MODEL;
      }
      if (!body) {
        const groq = await callGroq(evidence);
        if (groq) {
          body = validateAgainstEvidence(groq, evidence);
          if (body) modelUsed = env.GROQ_MODEL;
        }
      }
      if (body) generated = true;
    }
    if (!body) {
      body = fallbackBody(evidence);
      modelUsed = 'deterministic';
    }

    const created = new Date().toISOString();
    const insight: Insight = {
      cell: evidence.cell,
      area: evidence.area ?? null,
      created,
      model: modelUsed,
      status: modelUsed === 'deterministic' ? 'fallback' : 'ok',
      summary: body.summary,
      contributors: body.contributors,
      caveats: evidence.caveats ?? [],
      suggestions: body.suggestions,
      evidence,
      disclaimer: DISCLAIMER,
    };
    insights.push(insight);
    toSave.push({
      cell: evidence.cell,
      created_at: created,
      evidence,
      body: {
        model: modelUsed,
        status: insight.status,
        summary: body.summary,
        contributors: body.contributors,
        caveats: evidence.caveats ?? [],
        suggestions: body.suggestions,
        disclaimer: DISCLAIMER,
      },
      model: modelUsed,
      status: insight.status,
    });
  }

  if (toSave.length > 0) {
    await store.saveInsights(toSave).catch((error) => {
      logger.warn({ error: error instanceof Error ? error.message : error }, 'saving insights failed');
    });
  }

  return { insights, generated };
}

export const insightBudgetLeft = llmBudgetLeft;
