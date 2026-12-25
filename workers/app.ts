// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { routeAgentRequest } from "agents";
import { Hono } from "hono";
import { jwtVerify, createRemoteJWKSet } from "jose";
import { createRequestHandler } from "react-router";
import { app as apiApp } from "./index";
import { acceptInboundEmail, handleInboundQueue, type InboundJob } from "./inbound";
import { canAccessMailbox, DEV_USER } from "./lib/access";
import { handleResendWebhook } from "./routes/resend-webhook";
import type { Env } from "./types";

export { MailboxDO } from "./durableObject";
export { EmailAgent } from "./agent";

declare module "react-router" {
	export interface AppLoadContext {
		cloudflare: {
			env: Env;
			ctx: ExecutionContext;
		};
	}
}

const requestHandler = createRequestHandler(
	() => import("virtual:react-router/server-build"),
	import.meta.env.MODE,
);

function getAccessUrls(teamDomain: string) {
	const certsPath = "/cdn-cgi/access/certs";
	const teamUrl = new URL(teamDomain);
	const issuer = teamUrl.origin;
	const certsUrl = teamUrl.pathname.endsWith(certsPath)
		? teamUrl
		: new URL(certsPath, issuer);

	return { issuer, certsUrl };
}

// Main app that wraps the API and adds React Router fallback
const app = new Hono<{ Bindings: Env; Variables: { userEmail: string } }>();

// Resend delivery webhooks: authenticated by Svix signature, so registered before the Access
// middleware. The Cloudflare Access app needs a Bypass policy for this exact path.
const RESEND_WEBHOOK_PATH = "/api/webhooks/resend";
app.post(RESEND_WEBHOOK_PATH, handleResendWebhook);

// Cloudflare Access JWT validation middleware (production only)
app.use("*", async (c, next) => {
	// Skip validation in development
	if (import.meta.env.DEV) {
		c.set("userEmail", DEV_USER);
		return next();
	}

	const { POLICY_AUD, TEAM_DOMAIN } = c.env;

	// Fail closed in production if Access is not configured.
	if (!POLICY_AUD || !TEAM_DOMAIN) {
		return c.text(
			"Cloudflare Access must be configured in production. Set POLICY_AUD and TEAM_DOMAIN.",
			500,
		);
	}

	const token = c.req.header("cf-access-jwt-assertion");
	if (!token) {
		return c.text("Missing required CF Access JWT", 403);
	}

	let expectedIssuer = "(invalid TEAM_DOMAIN)";
	try {
		const { issuer, certsUrl } = getAccessUrls(TEAM_DOMAIN);
		expectedIssuer = issuer;
		const JWKS = createRemoteJWKSet(certsUrl);
		const { payload } = await jwtVerify(token, JWKS, {
			issuer,
			audience: POLICY_AUD,
		});
		// A person has an `email` claim. An Access service token (scripts, Claude) has none; its
		// identity is `common_name` = the token's Client ID. MAILBOX_ACCESS must list that ID,
		// else it gets no mailbox. Access itself only lets it in through a Service Auth policy.
		const identity = typeof payload.email === "string" && payload.email
			? payload.email
			: typeof payload.common_name === "string" ? payload.common_name : "";
		if (!identity) {
			return c.text("Access token has no email claim", 403);
		}
		// Per-mailbox authorization uses this (see lib/access.ts and MAILBOX_ACCESS).
		c.set("userEmail", identity.toLowerCase());
	} catch (e) {
		// Without this log a malformed TEAM_DOMAIN (e.g. missing "https://") makes
		// new URL() throw and surfaces as "expired token", sending you debugging the
		// wrong thing for hours. Log WHAT failed and what it validated against.
		// The token itself is never logged.
		console.error(
			"Access JWT rejected:", (e as Error).message,
			"| expected issuer:", expectedIssuer,
			"| expected aud:", POLICY_AUD ? `${POLICY_AUD.slice(0, 12)}…` : "(empty)",
			"| TEAM_DOMAIN:", TEAM_DOMAIN || "(empty)",
		);
		return c.text("Invalid or expired Access token", 403);
	}

	return next();
});

// Login window (public/sw.js, SessionBanner). Access runs the login first, so a visitor who gets
// here is signed in: close the window, or open the app if the browser does not allow that.
app.get("/signin", (c) =>
	c.html('<!doctype html><title>Signed in</title><p>Signed in.</p><script>window.close(); setTimeout(() => location.replace("/"), 500);</script>'),
);

// Mount the API routes
app.route("/", apiApp);

// Agent WebSocket routing - must be before React Router catch-all
app.all("/agents/*", async (c) => {
	// The agent instance name is the mailbox id; same rule as the HTTP API, for HTTP and WebSocket.
	const guard = (_req: Request, lobby: { name: string }) =>
		canAccessMailbox(c.env, c.var.userEmail, decodeURIComponent(lobby.name))
			? undefined
			: new Response("Forbidden", { status: 403 });
	const response = await routeAgentRequest(c.req.raw, c.env, {
		onBeforeConnect: guard,
		onBeforeRequest: guard,
	});
	if (response) return response;
	return c.text("Agent not found", 404);
});

// React Router catch-all: serves the SPA for all non-API routes
app.all("*", (c) => {
	return requestHandler(c.req.raw, {
		cloudflare: { env: c.env, ctx: c.executionCtx as ExecutionContext },
	});
});

// Export the Hono app with the inbound mail and queue handlers
export default {
	fetch: app.fetch,
	async email(message: ForwardableEmailMessage, env: Env) {
		try {
			await acceptInboundEmail(message, env);
		} catch (e) {
			console.error("Failed to accept incoming email:", (e as Error).message, (e as Error).stack);
			// Re-throw so the sending server gets a temporary failure and retries.
			// Swallowing the error would silently drop the email.
			throw e;
		}
	},
	queue: (batch: MessageBatch<InboundJob>, env: Env, ctx: ExecutionContext) => handleInboundQueue(batch, env, ctx),
} satisfies ExportedHandler<Env, InboundJob>;
