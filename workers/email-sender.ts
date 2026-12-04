// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Outbound email via the Resend REST API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Every failure throws a ResendError so callers can never silently drop a send
 * (upstream bug #84). `daily_quota_exceeded` / `monthly_quota_exceeded` are never
 * retried here: they only clear at the 00:00 UTC reset.
 */
import type { MailboxDO } from "./durableObject";
import { Folders } from "../shared/folders";
import type { Env } from "./types";

export interface SendEmailParams {
	to: string | string[];
	from: string | { email: string; name: string };
	subject: string;
	html?: string;
	text?: string;
	cc?: string | string[];
	bcc?: string | string[];
	replyTo?: string | { email: string; name: string };
	attachments?: {
		content: string; // base64 encoded
		filename: string;
		type: string;
		disposition: "attachment" | "inline";
		contentId?: string;
	}[];
	headers?: Record<string, string>;
}

export class ResendError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: string,
	) {
		super(message);
		this.name = "ResendError";
	}
	/** Quota errors only clear at the 00:00 UTC reset — never retry before then. */
	get isQuota() {
		return this.code === "daily_quota_exceeded" || this.code === "monthly_quota_exceeded";
	}
}

const RETRYABLE = new Set(["rate_limit_exceeded", "concurrent_idempotent_requests"]);

const formatAddress = (a: string | { email: string; name: string }) =>
	typeof a === "string" ? a : `${a.name.replace(/["<>]/g, "")} <${a.email}>`;

/**
 * Send one email through Resend.
 * @param idempotencyKey - stable per logical send (we use the internal email id); Resend keeps it 24 h.
 * @returns Resend's email id (webhooks reference it as `data.email_id`).
 */
export async function sendEmail(
	env: Env,
	params: SendEmailParams,
	idempotencyKey: string,
): Promise<{ resendId: string }> {
	const body = {
		from: formatAddress(params.from),
		to: params.to,
		subject: params.subject,
		...(params.html ? { html: params.html } : {}),
		...(params.text ? { text: params.text } : {}),
		...(params.cc ? { cc: params.cc } : {}),
		...(params.bcc ? { bcc: params.bcc } : {}),
		...(params.replyTo ? { reply_to: formatAddress(params.replyTo) } : {}),
		...(params.headers && Object.keys(params.headers).length > 0 ? { headers: params.headers } : {}),
		...(params.attachments?.length
			? {
					attachments: params.attachments.map((att) => ({
						content: att.content,
						filename: att.filename,
						content_type: att.type,
						...(att.contentId ? { content_id: att.contentId } : {}),
					})),
				}
			: {}),
	};

	for (let attempt = 0; ; attempt++) {
		const res = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${env.RESEND_KEY}`,
				"Content-Type": "application/json",
				"Idempotency-Key": idempotencyKey,
			},
			body: JSON.stringify(body),
		});
		if (res.ok) {
			const { id } = await res.json<{ id: string }>();
			return { resendId: id };
		}
		const err = await res.json<{ name?: string; message?: string }>().catch(() => ({}) as { name?: string; message?: string });
		const code = err.name ?? `http_${res.status}`;
		// One short retry for per-second limits / in-flight duplicates; the idempotency key makes it safe.
		if (attempt === 0 && RETRYABLE.has(code)) {
			const wait = Math.min(Number(res.headers.get("retry-after")) || 1, 2);
			await new Promise((r) => setTimeout(r, wait * 1000));
			continue;
		}
		throw new ResendError(err.message ?? `Resend responded ${res.status}`, res.status, code);
	}
}

/**
 * Send an email whose row is already stored in SENT. On success, record the Resend id in D1
 * so the webhook can attach the real Message-ID. On failure, move the row back to Drafts so
 * nothing is lost and the UI shows the error.
 */
export async function sendStoredEmail(
	env: Env,
	stub: DurableObjectStub<MailboxDO>,
	mailboxId: string,
	emailId: string,
	params: SendEmailParams,
): Promise<{ ok: true } | { ok: false; status: 429 | 502; error: string }> {
	try {
		const { resendId } = await sendEmail(env, params, emailId);
		await env.DB.prepare(
			`INSERT OR IGNORE INTO messages (mailbox_id, email_id, direction, resend_id, status, subject, counterpart, created_at)
			 VALUES (?1, ?2, 'out', ?3, 'queued', ?4, ?5, ?6)`,
		)
			.bind(mailboxId, emailId, resendId, params.subject, [params.to].flat().join(", "), new Date().toISOString())
			.run();
		return { ok: true };
	} catch (e) {
		console.error("Send failed:", (e as Error).message);
		await stub.moveEmail(emailId, Folders.DRAFT);
		if (e instanceof ResendError && (e.isQuota || e.code === "rate_limit_exceeded")) {
			return {
				ok: false,
				status: 429,
				error: e.isQuota
					? "Sending quota reached. It resets at 00:00 UTC (19:00 Toronto). The message was moved to Drafts."
					: "Resend rate limit hit. The message was moved to Drafts; try again in a few seconds.",
			};
		}
		return { ok: false, status: 502, error: `Send failed: ${(e as Error).message}. The message was moved to Drafts.` };
	}
}
