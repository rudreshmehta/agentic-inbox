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
