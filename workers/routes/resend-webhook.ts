// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Resend delivery webhooks (https://resend.com/docs/dashboard/webhooks/event-types).
 * Authenticated by the Svix signature, not by Cloudflare Access — the Access app needs a
 * Bypass policy for this one path.
 *
 * - Verifies the signature on the raw body; svix rejects timestamps more than 5 min off.
 * - Dedupes on svix-id (Svix retries).
 * - email.sent: stores Resend's real Message-ID on the Sent row so replies thread.
 * - delivered / bounced / complained: updates status; bounces + complaints go to suppression.
 */
import type { Context } from "hono";
import { Webhook } from "svix";
import { getMailboxStub } from "../lib/email-helpers";
import type { Env } from "../types";

type ResendEvent = {
	type: string;
	created_at: string;
	data: {
		email_id: string;
		message_id?: string;
		to?: string[];
		bounce?: { type?: string; subType?: string; message?: string };
	};
};

const STATUS: Record<string, string> = {
	"email.sent": "sent",
	"email.delivered": "delivered",
	"email.delivery_delayed": "delayed",
	"email.bounced": "bounced",
	"email.complained": "complained",
	"email.failed": "failed",
};

/** How long an email.sent without a D1 row may still be our own send whose insert is late. */
const RACE_WINDOW_MS = 10 * 60_000;

export async function handleResendWebhook(c: Context<{ Bindings: Env }>) {
	const raw = await c.req.text();
	let event: ResendEvent;
	try {
		// svix 2.x verify() only checks signature + timestamp; it returns nothing.
		new Webhook(c.env.RESEND_WEBHOOK_SECRET).verify(raw, {
			"svix-id": c.req.header("svix-id") ?? "",
			"svix-timestamp": c.req.header("svix-timestamp") ?? "",
			"svix-signature": c.req.header("svix-signature") ?? "",
		});
		event = JSON.parse(raw) as ResendEvent;
	} catch {
		return c.text("Invalid signature", 401);
	}

	const db = c.env.DB;
	const fresh = await db
		.prepare(`INSERT OR IGNORE INTO webhook_events (svix_id, type, received_at) VALUES (?1, ?2, ?3)`)
		.bind(c.req.header("svix-id"), event.type, new Date().toISOString())
		.run();
	if (fresh.meta.changes === 0) return c.text("duplicate", 200);

	const status = STATUS[event.type];
	if (!status) return c.text("ignored", 200);

	const row = await db
		.prepare(`SELECT mailbox_id, email_id FROM messages WHERE resend_id = ?1`)
		.bind(event.data.email_id)
		.first<{ mailbox_id: string; email_id: string }>();
	if (!row && event.type === "email.sent") {
		// Young event: the webhook beat our own D1 insert, let Svix retry. Older (or undated): the
		// send came from outside this app. Accept it, because Resend disables an endpoint that keeps failing.
		if (!(Date.now() - Date.parse(event.created_at) < RACE_WINDOW_MS)) return c.text("ignored, unknown email_id", 200);
		await db.prepare(`DELETE FROM webhook_events WHERE svix_id = ?1`).bind(c.req.header("svix-id")).run();
		return c.text("unknown email_id, retry later", 503);
	}

	const messageId = event.data.message_id?.replace(/^<|>$/g, "") || null;
	await db
		.prepare(`UPDATE messages SET status = ?1, message_id = COALESCE(?2, message_id) WHERE resend_id = ?3`)
		.bind(status, messageId, event.data.email_id)
		.run();

	if (row && messageId && event.type === "email.sent") {
		await getMailboxStub(c.env, row.mailbox_id).setMessageId(row.email_id, messageId);
	}

	const recipients = event.data.to ?? [];
	if (recipients.length > 0 && (event.type === "email.complained" || (event.type === "email.bounced" && event.data.bounce?.type === "Permanent"))) {
		const reason = event.type === "email.complained" ? "complaint" : "hard_bounce";
		const now = new Date().toISOString();
		await db.batch(
			recipients.map((addr) =>
				db
					.prepare(`INSERT OR IGNORE INTO suppression (email, reason, source, created_at) VALUES (?1, ?2, 'resend', ?3)`)
					.bind(addr.toLowerCase(), reason, now),
			),
		);
	}
	return c.text("ok", 200);
}
