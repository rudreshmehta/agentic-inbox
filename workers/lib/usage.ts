// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Daily (UTC) counters in D1 that keep the agents inside free quotas.
 *
 * Workers AI does not report neurons per call, so AI spend is an *estimate* per model
 * call (from the plan's measurements: 10k units ≈ 36 kimi-k2.5 drafts ≈ 321 glm-4.7-flash
 * drafts). The Cloudflare dashboard stays the source of truth; this only stops us early.
 */
import type { Env } from "../types";

const UNITS_PER_CALL: Record<string, number> = {
	"@cf/moonshotai/kimi-k2.5": 280, // retired by Cloudflare 2026-11-20
	"@cf/zai-org/glm-5.3": 600, // estimate: ~2x kimi per token ($1.40 / $4.40 per M in / out)
	"@cf/zai-org/glm-4.7-flash": 32,
	"@cf/qwen/qwen3-30b-a3b-fp8": 27,
	"@cf/meta/llama-3.1-8b-instruct-fast": 5,
	"@cf/meta/llama-4-scout-17b-16e-instruct": 30,
};
const DEFAULT_UNITS = 280; // unknown model: assume the expensive end

const utcDay = () => new Date().toISOString().slice(0, 10);

async function bump(env: Env, counter: string, by: number): Promise<number> {
	const row = await env.DB.prepare(
		`INSERT INTO usage_counters (day, counter, value) VALUES (?1, ?2, ?3)
		 ON CONFLICT (tenant_id, day, counter) DO UPDATE SET value = value + excluded.value
		 RETURNING value`,
	)
		.bind(utcDay(), counter, by)
		.first<{ value: number }>();
	return row?.value ?? by;
}

async function read(env: Env, counter: string): Promise<number> {
	const row = await env.DB.prepare(`SELECT value FROM usage_counters WHERE day = ?1 AND counter = ?2`)
		.bind(utcDay(), counter)
		.first<{ value: number }>();
	return row?.value ?? 0;
}

const budget = (env: Env) => Number(env.AI_DAILY_UNIT_BUDGET) || 8000;

/** True if `calls` calls to `model` still fit today's budget. Does not spend. */
export async function aiBudgetAllows(env: Env, model: string, calls = 1) {
	return (await read(env, "ai_units")) + (UNITS_PER_CALL[model] ?? DEFAULT_UNITS) * calls <= budget(env);
}

/** Record spend after a call. */
export async function recordAiUse(env: Env, model: string, calls = 1) {
	await bump(env, "ai_units", (UNITS_PER_CALL[model] ?? DEFAULT_UNITS) * calls);
}

/** Count one auto-draft for this sender today; false once over the per-sender cap. */
export async function takeAutoDraftSlot(env: Env, sender: string) {
	const cap = Number(env.AUTO_DRAFTS_PER_SENDER_DAY) || 3;
	return (await bump(env, `auto_draft:${sender.toLowerCase()}`, 1)) <= cap;
}
