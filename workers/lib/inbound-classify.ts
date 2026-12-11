// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Cheap inbound triage (idea of upstream PR #50, without per-mail DNS lookups or extra AI):
 *
 *  - spam:      Cloudflare's own Authentication-Results says DMARC failed → store in Spam.
 *  - skipDraft: spam, or automated/bulk mail (no-reply senders, Auto-Submitted, List-*,
 *               Precedence bulk) → no auto-draft. Saves AI budget; nobody should answer those.
 *
 * Only the Authentication-Results header added by mx.cloudflare.net is trusted. A sender can
 * put any other Authentication-Results header into the message itself.
 */

export type HeaderLine = { key: string; value: string };
export type InboundClass = { spam: boolean; skipDraft: string | null };

const AUTOMATED_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|notify|alerts?)([+._-]|@)/i;

export function classifyInbound(sender: string, headers: HeaderLine[]): InboundClass {
	const get = (name: string) => headers.filter((h) => h.key.toLowerCase() === name).map((h) => String(h.value));

	const cfAuth = get("authentication-results").find((v) => v.trim().toLowerCase().startsWith("mx.cloudflare.net"));
	const dmarcFail = !!cfAuth && /\bdmarc=fail\b/i.test(cfAuth);
	if (dmarcFail) return { spam: true, skipDraft: "dmarc_fail" };

	if (AUTOMATED_SENDER.test(sender.trim())) return { spam: false, skipDraft: "automated_sender" };
	const autoSubmitted = get("auto-submitted").some((v) => v.trim().toLowerCase() !== "no");
	if (autoSubmitted) return { spam: false, skipDraft: "auto_submitted" };
	if (get("precedence").some((v) => /^(bulk|list|junk)$/i.test(v.trim()))) return { spam: false, skipDraft: "bulk" };
	if (get("list-id").length > 0 || get("list-unsubscribe").length > 0) return { spam: false, skipDraft: "mailing_list" };

	return { spam: false, skipDraft: null };
}
