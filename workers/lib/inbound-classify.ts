// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Cheap inbound triage (idea of upstream PR #50, without per-mail DNS lookups or extra AI):
 *
 *  - spam:      Cloudflare's own Authentication-Results says DMARC failed → store in Spam.
 *  - skipDraft: spam, or automated/bulk mail (no-reply senders, Auto-Submitted, List-*,
 *               Precedence bulk) → no auto-draft. Saves AI budget; nobody should answer those.
 *               Also: mailbox only in Cc/Bcc, mail sent through a bulk/transactional sending
 *               service (from outside our domains), and codes / sign-in / confirm / sign-request
 *               mails found by subject. These rules cost 0 AI units.
 *
 * Only the Authentication-Results header added by mx.cloudflare.net is trusted. A sender can
 * put any other Authentication-Results header into the message itself.
 */

export type HeaderLine = { key: string; value: string };
export type InboundClass = { spam: boolean; skipDraft: string | null };
export type InboundMail = {
	/** Mailbox that received the mail (envelope recipient). */
	mailbox?: string;
	/** Addresses in the To header. */
	to?: string[];
	subject?: string;
	/** Our own domains (DOMAINS var). Our outbound mail also goes through a sending service. */
	ownDomains?: string[];
};

const AUTOMATED_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|notify|alerts?)([+._-]|@)/i;

// Header names that only bulk/transactional sending services add (SES, Postmark, SendGrid,
// Mailgun, Mailchimp/Mandrill, SparkPost, HubSpot, Salesforce MC). Person-to-person mail from
// Gmail, Outlook or Workspace has none of them.
const ESP_HEADER = /^(feedback-id|x-ses-outgoing|x-pm-message-id|x-sg-eid|x-sg-id|x-mailgun-[a-z-]+|x-mandrill-user|x-mc-user|x-msys-api|x-hs-[a-z-]+|x-sfmc-stack|x-campaign(id)?)$/i;

// Subjects of mails that never need a reply: codes, sign-in alerts, confirm/verify, password,
// e-signature notices, welcome mails.
const NO_REPLY_SUBJECT = [
	/\b(verification|verify|login|log-in|sign-in|signin|security|one-time|access|authentication|confirmation|2fa|otp)\s+(code|pin|link)\b/i,
	/\b(one-time\s+pass(word|code)|otp|2fa|two-factor|two-step)\b/i,
	/\b(verify|confirm)\s+(your\s+)?(email|e-mail|account|address|identity|subscription)\b/i,
	/\b(password\s+reset|reset\s+(your\s+)?password|password\s+(changed|updated))\b/i,
	/\b(new\s+(sign-in|sign\s+in|login|log-in|device)|(sign-in|login)\s+(detected|attempt|alert)|security\s+alert)\b/i,
	/\b(invited\s+to\s+sign|signature\s+request|please\s+(review\s+and\s+)?sign|document\s+copy|has\s+been\s+(completed|signed))\b/i,
	/^\s*welcome\s+to\b/i,
];

const domainOf = (addr: string) => addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();

export function classifyInbound(sender: string, headers: HeaderLine[], mail: InboundMail = {}): InboundClass {
	const get = (name: string) => headers.filter((h) => h.key.toLowerCase() === name).map((h) => String(h.value));

	const cfAuth = get("authentication-results").find((v) => v.trim().toLowerCase().startsWith("mx.cloudflare.net"));
	const dmarcFail = !!cfAuth && /\bdmarc=fail\b/i.test(cfAuth);
	if (dmarcFail) return { spam: true, skipDraft: "dmarc_fail" };

	if (AUTOMATED_SENDER.test(sender.trim())) return { spam: false, skipDraft: "automated_sender" };
	const autoSubmitted = get("auto-submitted").some((v) => v.trim().toLowerCase() !== "no");
	if (autoSubmitted) return { spam: false, skipDraft: "auto_submitted" };
	if (get("precedence").some((v) => /^(bulk|list|junk)$/i.test(v.trim()))) return { spam: false, skipDraft: "bulk" };
	if (get("list-id").length > 0 || get("list-unsubscribe").length > 0) return { spam: false, skipDraft: "mailing_list" };

	// Mailbox got the mail as Cc or Bcc: it is for information, the To person answers.
	if (mail.mailbox && mail.to && !mail.to.some((a) => a.toLowerCase() === mail.mailbox!.toLowerCase())) {
		return { spam: false, skipDraft: "cc_or_bcc" };
	}

	const own = (mail.ownDomains ?? []).map((d) => d.toLowerCase());
	if (!own.includes(domainOf(sender.trim())) && headers.some((h) => ESP_HEADER.test(h.key.trim()))) {
		return { spam: false, skipDraft: "sending_service" };
	}

	if (mail.subject && NO_REPLY_SUBJECT.some((r) => r.test(mail.subject!))) return { spam: false, skipDraft: "no_reply_subject" };

	return { spam: false, skipDraft: null };
}
