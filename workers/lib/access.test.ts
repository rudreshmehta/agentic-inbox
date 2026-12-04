// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { canAccessMailbox, isAdmin, visibleMailboxes, DEV_USER } from "./access.ts";

const env = {
	MAILBOX_ACCESS: {
		"Owner@Example.com": ["*"],
		"staff@example.com": ["Info@ovalis.example"],
	},
} as any;

test("T9: a user only reaches the mailboxes granted to them", () => {
	assert.equal(canAccessMailbox(env, "staff@example.com", "info@ovalis.example"), true);
	assert.equal(canAccessMailbox(env, "staff@example.com", "owner@ovalis.example"), false);
	assert.equal(isAdmin(env, "staff@example.com"), false);
});

test("'*' grants every mailbox and admin; keys match case-insensitively", () => {
	assert.equal(canAccessMailbox(env, "owner@example.com", "anything@ovalis.example"), true);
	assert.equal(isAdmin(env, "OWNER@example.com"), true);
});

test("unknown or missing users get nothing", () => {
	assert.equal(canAccessMailbox(env, "stranger@example.com", "info@ovalis.example"), false);
	assert.equal(canAccessMailbox(env, undefined, "info@ovalis.example"), false);
	assert.equal(canAccessMailbox({} as any, "owner@example.com", "info@ovalis.example"), false);
	assert.deepEqual(visibleMailboxes(env, "stranger@example.com", [{ id: "info@ovalis.example" }]), []);
});

test("local dev user is admin", () => {
	assert.equal(isAdmin({} as any, DEV_USER), true);
});

test("MAILBOX_ACCESS as a JSON-string secret; malformed JSON grants nothing", () => {
	const secret = { MAILBOX_ACCESS: JSON.stringify(env.MAILBOX_ACCESS) } as any;
	assert.equal(isAdmin(secret, "owner@example.com"), true);
	assert.equal(canAccessMailbox(secret, "staff@example.com", "info@ovalis.example"), true);
	assert.equal(canAccessMailbox({ MAILBOX_ACCESS: "{not json" } as any, "owner@example.com", "x@y"), false);
});
