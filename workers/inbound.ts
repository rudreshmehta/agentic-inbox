// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Inbound mail, split in two so the SMTP-facing handler stays inside the Free plan's 10 ms CPU:
 *
 *   email()  — envelope recipient → mailbox check (unknown → 550) → raw bytes to R2 (system of
 *              record) → Queue message → backup copy to Gmail. No parsing, no AI. Errors rethrow so
 *              the sender gets a 4xx and retries.
 *   queue()  — parse from R2, store in the mailbox DO (idempotent on the R2 key), mirror metadata
 *              to D1, then trigger the auto-draft agent.
 */
import { getAgentByName } from "agents";
import PostalMime from "postal-mime";
import type { StoredAttachment } from "./lib/attachments";
import { classifyInbound } from "./lib/inbound-classify";
import { decideInboundMailbox } from "./lib/inbound-mailbox";
import { Folders } from "../shared/folders";
import type { Env } from "./types";

export type InboundJob = { key: string; mailboxId: string };

const MAX_EMAIL_SIZE = 25 * 1024 * 1024;

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function acceptInboundEmail(message: ForwardableEmailMessage, env: Env) {
	const decision = decideInboundMailbox({
		envelopeTo: message.to,
		allowedAddresses: (env.EMAIL_ADDRESSES ?? []) as string[],
	});
	if (decision.action !== "deliver" || !(await env.BUCKET.head(`mailboxes/${decision.mailboxId}.json`))) {
		message.setReject("550 5.1.1 No such mailbox here");
		return;
	}
	if (message.rawSize > MAX_EMAIL_SIZE) {
		message.setReject("552 5.3.4 Message too large");
		return;
	}
	const mailboxId = decision.mailboxId;

	// Same recipient + Message-ID → same key, so a retried delivery is stored once.
	const messageIdHeader = message.headers.get("message-id")?.trim();
	const hash = await sha256Hex(`${mailboxId}\n${messageIdHeader || crypto.randomUUID()}`);
	const key = `raw/${hash.slice(0, 32)}.eml`;

	if (!(await env.BUCKET.head(key))) {
		await env.BUCKET.put(key, message.raw.pipeThrough(new FixedLengthStream(message.rawSize)), {
			customMetadata: { mailboxId, envelopeFrom: message.from, receivedAt: new Date().toISOString() },
		});
	}
	// Enqueue even when the object already existed: a previous attempt may have died before this line.
	await env.INBOUND_QUEUE.send({ key, mailboxId } satisfies InboundJob);

	// The mail is already safe in R2 + queue; a failed backup copy must not make the sender retry.
	if (env.BACKUP_FORWARD_TO) {
		try {
			await message.forward(env.BACKUP_FORWARD_TO);
		} catch (e) {
			console.error("Backup forward failed:", (e as Error).message);
		}
	}
}

export async function storeInboundEmail(job: InboundJob, env: Env, ctx: ExecutionContext) {
	const { key, mailboxId } = job;
	const emailId = key.slice("raw/".length, -".eml".length);
	// Mailbox deleted while this job waited in the queue: drop it instead of refilling the wiped DO.
	if (!(await env.BUCKET.head(`mailboxes/${mailboxId}.json`))) {
		await env.BUCKET.delete(key);
		return;
	}
	const stub = env.MAILBOX.get(env.MAILBOX.idFromName(mailboxId));
	if (await stub.getEmail(emailId)) return; // already stored by an earlier delivery of this job

	const obj = await env.BUCKET.get(key);
	if (!obj) throw new Error(`Raw email ${key} missing from R2`);
	const parsedEmail = await new PostalMime().parse(await obj.arrayBuffer());

	const allRecipients = (parsedEmail.to ?? []).map((t) => t.address?.toLowerCase()).filter(Boolean) as string[];
	const ccRecipients = (parsedEmail.cc || []).map((e) => e.address?.toLowerCase()).filter(Boolean) as string[];
	const bccRecipients = (parsedEmail.bcc || []).map((e) => e.address?.toLowerCase()).filter(Boolean) as string[];

	const attachmentData: StoredAttachment[] = [];
	for (const [i, att] of (parsedEmail.attachments ?? []).entries()) {
		const attId = `${emailId}-${i}`; // deterministic so a retry overwrites instead of orphaning
		const filename = (att.filename || "untitled").replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_");
		await env.BUCKET.put(`attachments/${emailId}/${attId}/${filename}`, att.content);
		attachmentData.push({ id: attId, email_id: emailId, filename, mimetype: att.mimeType,
			size: typeof att.content === "string" ? att.content.length : att.content.byteLength,
			content_id: att.contentId || null, disposition: att.disposition || "attachment" });
	}

	const extractMsgId = (s: string) => {
		const m = s.match(/<([^>]+)>/);
		const id = m ? m[1] : s.trim().split(/\s+/)[0];
		return id && id.length <= 998 ? id : "";
	};
	const inReplyTo = (parsedEmail.inReplyTo ? extractMsgId(parsedEmail.inReplyTo) : "") || null;
	const emailReferences = parsedEmail.references ? parsedEmail.references.split(/\s+/).filter(Boolean).map(extractMsgId).filter(Boolean) : [];
	let parentMessageIds = [...new Set([...emailReferences, ...(inReplyTo ? [inReplyTo] : [])])];
	if (parentMessageIds.length > 50) {
		// Bound SQL variables while retaining the chain root and most recent parents.
		parentMessageIds = [parentMessageIds[0], ...parentMessageIds.slice(-49)];
	}
	// RFC Message-IDs in reply headers refer to rows whose thread IDs are local UUIDs.
	const existingThread = parentMessageIds.length > 0 ? await stub.findThreadByMessageIds(parentMessageIds) : null;
	let threadId = existingThread || emailReferences[0] || inReplyTo || emailId;

	if (!inReplyTo && emailReferences.length === 0) {
		const subjectThread = await (stub as any).findThreadBySubject(parsedEmail.subject || "", parsedEmail.from?.address || undefined);
		if (subjectThread) threadId = subjectThread;
	}

	const originalMessageId = (parsedEmail.messageId ? extractMsgId(parsedEmail.messageId) : "") || null;
	const sender = (parsedEmail.from?.address || "").toLowerCase();
	const receivedAt = obj.customMetadata?.receivedAt ?? new Date().toISOString();

	await env.DB.prepare(
		`INSERT OR IGNORE INTO messages (mailbox_id, email_id, direction, r2_key, message_id, status, subject, counterpart, created_at)
		 VALUES (?1, ?2, 'in', ?3, ?4, 'stored', ?5, ?6, ?7)`,
	).bind(mailboxId, emailId, key, originalMessageId, parsedEmail.subject || "", sender, receivedAt).run();

	const triage = classifyInbound(sender, parsedEmail.headers ?? [], {
		mailbox: mailboxId, to: allRecipients, subject: parsedEmail.subject || "",
		ownDomains: (env.DOMAINS || "").split(",").map((d) => d.trim()).filter(Boolean),
	});
	await stub.createEmail(triage.spam ? Folders.SPAM : Folders.INBOX, {
		id: emailId, subject: parsedEmail.subject || "",
		sender, recipient: allRecipients.join(", ") || mailboxId,
		cc: ccRecipients.join(", ") || null, bcc: bccRecipients.join(", ") || null,
		date: receivedAt, // receive time, not the email's Date header
		body: parsedEmail.html || parsedEmail.text || "",
		in_reply_to: inReplyTo, email_references: emailReferences.length > 0 ? JSON.stringify(emailReferences) : null,
		thread_id: threadId, message_id: originalMessageId, raw_headers: JSON.stringify(parsedEmail.headers),
	}, attachmentData);

	if (triage.skipDraft) {
		console.log("Auto-draft not triggered:", triage.skipDraft, emailId);
		return;
	}
	// getAgentByName sets the agent's name (partyserver room); a bare stub.fetch is rejected.
	ctx.waitUntil(getAgentByName(env.EMAIL_AGENT, mailboxId)
		.then((agent) => agent.fetch(new Request("https://agents/onNewEmail", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mailboxId, emailId, sender, subject: parsedEmail.subject || "", threadId }),
		})))
		.catch((e) => console.error("Auto-draft trigger failed:", (e as Error).message)));
}

export async function handleInboundQueue(batch: MessageBatch<InboundJob>, env: Env, ctx: ExecutionContext) {
	for (const msg of batch.messages) {
		try {
			await storeInboundEmail(msg.body, env, ctx);
			msg.ack();
		} catch (e) {
			console.error(`Inbound store failed for ${msg.body.key}:`, (e as Error).message);
			msg.retry({ delaySeconds: 60 });
		}
	}
}
