// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

export interface Env extends Cloudflare.Env {
	// POLICY_AUD, TEAM_DOMAIN: plain vars in wrangler.jsonc, typed by `wrangler types`.
	/** Resend API key: send-only, restricted to one domain. */
	RESEND_KEY: string;
	/** Resend webhook signing secret (whsec_…). */
	RESEND_WEBHOOK_SECRET: string;
	/** JSON: Access email → mailbox ids it may open, or ["*"] for admin. */
	MAILBOX_ACCESS?: string;
	/** Every accepted inbound mail is also forwarded here (a verified Email Routing destination). */
	BACKUP_FORWARD_TO?: string;
}
