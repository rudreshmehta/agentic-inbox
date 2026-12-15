// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyInbound } from "./inbound-classify.ts";

const cf = (v: string) => ({ key: "authentication-results", value: `mx.cloudflare.net; ${v}` });

test("normal person-to-person mail: inbox, auto-draft allowed", () => {
	assert.deepEqual(classifyInbound("anna@example.com", [cf("dkim=pass; dmarc=pass header.from=example.com")]), { spam: false, skipDraft: null });
	assert.deepEqual(classifyInbound("anna@example.com", []), { spam: false, skipDraft: null });
});

test("Cloudflare-reported DMARC fail → spam, no draft", () => {
	assert.deepEqual(classifyInbound("ceo@bank.example", [cf("dkim=none; dmarc=fail (p=REJECT) header.from=bank.example")]), { spam: true, skipDraft: "dmarc_fail" });
});

test("forged Authentication-Results from the sender is ignored", () => {
	const headers = [cf("dmarc=pass header.from=example.com"), { key: "Authentication-Results", value: "evil.example; dmarc=fail" }];
	assert.equal(classifyInbound("anna@example.com", headers).spam, false);
	const forgedPass = [{ key: "authentication-results", value: "evil.example; dmarc=pass" }, cf("dmarc=fail")];
	assert.equal(classifyInbound("x@example.com", forgedPass).spam, true);
});

test("automated and bulk mail: inbox, no draft", () => {
	assert.equal(classifyInbound("noreply@notify.cloudflare.com", []).skipDraft, "automated_sender");
	assert.equal(classifyInbound("no-reply@github.com", []).skipDraft, "automated_sender");
	assert.equal(classifyInbound("MAILER-DAEMON@mx.example", []).skipDraft, "automated_sender");
	assert.equal(classifyInbound("bob@example.com", [{ key: "auto-submitted", value: "auto-replied" }]).skipDraft, "auto_submitted");
	assert.equal(classifyInbound("bob@example.com", [{ key: "auto-submitted", value: "no" }]).skipDraft, null);
	assert.equal(classifyInbound("news@shop.example", [{ key: "precedence", value: "bulk" }]).skipDraft, "bulk");
	assert.equal(classifyInbound("list@groups.example", [{ key: "list-id", value: "<x.groups.example>" }]).skipDraft, "mailing_list");
	assert.equal(classifyInbound("notifyme@example.com", []).skipDraft, null); // only exact automated local parts
});

const mb = "admin@ovalistech.com";
const own = { mailbox: mb, to: [mb], ownDomains: ["ovalistech.com"] };

test("mailbox only in Cc or Bcc: no draft", () => {
	const m = { mailbox: "m.rudresh@ovalistech.com", to: ["staff.personal@example.com"], ownDomains: ["ovalistech.com"] };
	assert.equal(classifyInbound("admin@ovalistech.com", [], { ...m, subject: "Pay statement - November 2026" }).skipDraft, "cc_or_bcc");
	assert.equal(classifyInbound("anna@example.com", [], { ...m, to: [] }).skipDraft, "cc_or_bcc"); // Bcc, empty To
	assert.equal(classifyInbound("anna@example.com", [], { ...own, to: ["ADMIN@ovalistech.com", "x@example.com"], subject: "Quote" }).skipDraft, null);
});

test("transactional sending service (SES, Postmark) from outside: no draft", () => {
	// DocuSeal via SES, no List-* or Auto-Submitted headers.
	const ses = [{ key: "feedback-id", value: "1.us-east-1.x:AmazonSES" }, { key: "x-ses-outgoing", value: "2026.12.14-54.240.8.1" }];
	assert.equal(classifyInbound("info@docuseal.com", ses, { ...own, subject: "Shivang Tripathi - New Employee Information has been completed" }).skipDraft, "sending_service");
	// Wave via Postmark.
	assert.equal(classifyInbound("welcome@waveapps.com", [{ key: "x-pm-message-id", value: "abc" }], { ...own, subject: "Welcome to Wave!" }).skipDraft, "sending_service");
	// Our own mail also goes out through Resend/SES: still allowed.
	assert.equal(classifyInbound("t.shivang@ovalistech.com", ses, { ...own, subject: "Client call notes" }).skipDraft, null);
});

test("code / sign-in / confirm / sign-request subjects: no draft", () => {
	for (const subject of [
		"Confirm email", "Your verification code is 482913", "Cloudflare Access login code for mail.ovalistech.com",
		"Your one-time passcode", "Reset your password", "New sign-in detected", "Security alert for your account",
		"You are invited to sign a document", "Your document copy", "Welcome to DocuSeal", "Verify your email address",
	]) assert.equal(classifyInbound("person@example.com", [], { ...own, subject }).skipDraft, "no_reply_subject", subject);
	for (const subject of ["Quote for 20 laptops", "Re: meeting on Monday", "Can you sign the lease on Friday?", "Access to the shared drive"]) {
		assert.equal(classifyInbound("person@example.com", [], { ...own, subject }).skipDraft, null, subject);
	}
});

test("marketing with List-Unsubscribe: no draft", () => {
	const h = [{ key: "list-unsubscribe", value: "<https://x.example/u>" }];
	assert.equal(classifyInbound("marketing@comms.waveapps.com", h, { ...own, subject: "How to get the most out of Wave" }).skipDraft, "mailing_list");
	assert.equal(classifyInbound("kriti@docuseal.org", h, { ...own, subject: "Automate document signing" }).skipDraft, "mailing_list");
});
