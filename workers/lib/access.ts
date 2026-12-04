// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Per-mailbox authorization. The Access JWT `email` claim identifies the user; the
 * MAILBOX_ACCESS var maps that email to the mailboxes it may open ("*" = all, admin).
 * Anyone not listed gets nothing. Stage 2 moves this map into D1.
 */
import type { Env } from "../types";

/** Set as userEmail only by the local-dev branch of the Access middleware. */
export const DEV_USER = "dev@localhost";

function grants(env: Env, userEmail: string | undefined): "*" | string[] {
	if (!userEmail) return [];
	if (userEmail === DEV_USER) return "*";
	const map = (env.MAILBOX_ACCESS ?? {}) as Record<string, string[]>;
	const entry = Object.entries(map).find(([user]) => user.toLowerCase() === userEmail.toLowerCase());
	const list = (entry?.[1] ?? []).map((m) => m.toLowerCase());
	return list.includes("*") ? "*" : list;
}

export function canAccessMailbox(env: Env, userEmail: string | undefined, mailboxId: string) {
	const g = grants(env, userEmail);
	return g === "*" || g.includes(mailboxId.toLowerCase());
}

export function isAdmin(env: Env, userEmail: string | undefined) {
	return grants(env, userEmail) === "*";
}

export function visibleMailboxes<T extends { id: string }>(env: Env, userEmail: string | undefined, all: T[]) {
	return all.filter((m) => canAccessMailbox(env, userEmail, m.id));
}
