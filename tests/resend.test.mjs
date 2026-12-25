// Run with: node --test tests/resend.test.mjs
// Resend sender (T8: daily 429 vs per-second 429) and webhook (signature, dedupe, Message-ID) on real workerd.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Webhook } from "svix";

const SECRET = "whsec_" + Buffer.from("test-secret-0123456789").toString("base64");

const fixture = `
import { Hono } from "hono";
import { sendEmail, sendStoredEmail, ResendError } from "./workers/email-sender.ts";
import { handleResendWebhook } from "./workers/routes/resend-webhook.ts";
import { MailboxDO } from "./workers/durableObject/index.ts";
export { MailboxDO };

// Scripted Resend API: each test pushes the responses it wants.
const script = [];
let calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) });
  const next = script.shift();
  return new Response(JSON.stringify(next.body), { status: next.status, headers: next.headers ?? {} });
};

const app = new Hono();
app.onError((e, c) => c.text("ERR " + e.message + " " + e.stack, 500));
app.post("/api/webhooks/resend", handleResendWebhook);
app.post("/migrate", async (c) => { for (const s of await c.req.json()) await c.env.DB.prepare(s).run(); return c.json({}); });
app.post("/send", async (c) => {
  const { responses, stored } = await c.req.json();
  script.length = 0; script.push(...responses); calls = [];
  const params = { to: "a@example.net", from: "me@example.com", subject: "Hi", text: "x" };
  if (stored) {
    const stub = c.env.MAILBOX.get(c.env.MAILBOX.idFromName("me@example.com"));
    await stub.createEmail("sent", { id: stored, subject: "Hi", sender: "me@example.com", recipient: "a@example.net", date: new Date().toISOString(), body: "x" }, []);
    const result = await sendStoredEmail(c.env, stub, "me@example.com", stored, params);
    return c.json({ result, calls, email: await stub.getEmail(stored) });
  }
  try { return c.json({ ok: await sendEmail(c.env, params, "key-1"), calls }); }
  catch (e) { return c.json({ error: { code: e.code, status: e.status, isQuota: e.isQuota }, calls }); }
});
app.get("/email/:id", async (c) => {
  const stub = c.env.MAILBOX.get(c.env.MAILBOX.idFromName("me@example.com"));
  return c.json({ email: await stub.getEmail(c.req.param("id")), suppression: (await c.env.DB.prepare("SELECT * FROM suppression").all()).results, messages: (await c.env.DB.prepare("SELECT * FROM messages").all()).results });
});
export default app;
`;

test("Resend sender and webhook", { timeout: 60_000 }, async (t) => {
	const bundle = await build({
		stdin: { contents: fixture, resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
		bundle: true, write: false, format: "esm", target: "es2022", platform: "neutral",
		mainFields: ["module", "main"], external: ["cloudflare:*", "node:*"], alias: { crypto: "node:crypto" },
	});
	const mf = new Miniflare(convertV4MiniflareOptions({
		modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-03-12",
		compatibilityFlags: ["nodejs_compat"], port: 0,
		durableObjects: { MAILBOX: { className: "MailboxDO", useSQLite: true } },
		d1Databases: ["DB"], bindings: { RESEND_KEY: "re_test", RESEND_WEBHOOK_SECRET: SECRET },
	}));
	t.after(() => mf.dispose());
	const post = async (path, body, headers = {}) => {
		const r = await mf.dispatchFetch(`http://localhost${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers });
		return { status: r.status, text: await r.text() };
	};
	const migration = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8")
		.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
	await post("/migrate", migration);

	await t.test("sends with Idempotency-Key, Bearer auth and Resend field names", async () => {
		const r = JSON.parse((await post("/send", { responses: [{ status: 200, body: { id: "re-1" } }] })).text);
		assert.deepEqual(r.ok, { resendId: "re-1" });
		assert.equal(r.calls[0].url, "https://api.resend.com/emails");
		assert.equal(r.calls[0].headers["idempotency-key"], "key-1");
		assert.equal(r.calls[0].headers.authorization, "Bearer re_test");
	});

	await t.test("T8: daily quota 429 is never retried and is flagged as quota", async () => {
		const r = JSON.parse((await post("/send", { responses: [{ status: 429, body: { name: "daily_quota_exceeded", message: "quota" } }] })).text);
		assert.equal(r.calls.length, 1);
		assert.deepEqual(r.error, { code: "daily_quota_exceeded", status: 429, isQuota: true });
	});

	await t.test("T8: per-second 429 is retried once with the same key", async () => {
		const r = JSON.parse((await post("/send", { responses: [
			{ status: 429, body: { name: "rate_limit_exceeded" }, headers: { "retry-after": "1" } },
			{ status: 200, body: { id: "re-2" } },
		] })).text);
		assert.equal(r.calls.length, 2);
		assert.equal(r.calls[1].headers["idempotency-key"], "key-1");
		assert.deepEqual(r.ok, { resendId: "re-2" });
	});

	await t.test("changed-payload 409 is not retried", async () => {
		const r = JSON.parse((await post("/send", { responses: [{ status: 409, body: { name: "invalid_idempotent_request" } }] })).text);
		assert.equal(r.calls.length, 1);
		assert.equal(r.error.code, "invalid_idempotent_request");
	});

	await t.test("failed stored send moves the message back to Drafts", async () => {
		const r = JSON.parse((await post("/send", { stored: "e-fail", responses: [{ status: 500, body: { name: "application_error" } }] })).text);
		assert.equal(r.result.ok, false);
		assert.equal(r.result.status, 502);
		assert.equal(r.email.folder_id, "draft");
	});

	const wh = new Webhook(SECRET);
	const sign = (id, payload) => {
		const ts = new Date();
		return { "svix-id": id, "svix-timestamp": String(Math.floor(ts / 1000)), "svix-signature": wh.sign(id, ts, payload), "content-type": "application/json" };
	};

	await t.test("webhook: bad signature → 401", async () => {
		const r = await post("/api/webhooks/resend", "{}", { "svix-id": "x", "svix-timestamp": String(Math.floor(Date.now() / 1000)), "svix-signature": "v1,bad" });
		assert.equal(r.status, 401);
	});

	await t.test("webhook: email.sent stores real Message-ID; duplicate is ignored; complaint suppresses", async () => {
		const sent = JSON.parse((await post("/send", { stored: "e-ok", responses: [{ status: 200, body: { id: "re-ok" } }] })).text);
		assert.equal(sent.result.ok, true);
		const payload = JSON.stringify({ type: "email.sent", created_at: "", data: { email_id: "re-ok", message_id: "<real-id@resend.dev>", to: ["a@example.net"] } });
		const headers = sign("msg_1", payload);
		assert.equal((await post("/api/webhooks/resend", payload, headers)).text, "ok");
		assert.equal((await post("/api/webhooks/resend", payload, headers)).text, "duplicate");
		const complaint = JSON.stringify({ type: "email.complained", created_at: "", data: { email_id: "re-ok", to: ["A@example.net"] } });
		assert.equal((await post("/api/webhooks/resend", complaint, sign("msg_2", complaint))).text, "ok");
		const state = JSON.parse(await (await mf.dispatchFetch("http://localhost/email/e-ok")).text());
		assert.equal(state.email.message_id, "real-id@resend.dev");
		assert.equal(state.suppression[0].email, "a@example.net");
		assert.equal(state.messages.find((m) => m.resend_id === "re-ok").status, "complained");
	});

	await t.test("webhook: email.sent for unknown email_id → 503 so Svix retries", async () => {
		const payload = JSON.stringify({ type: "email.sent", created_at: new Date().toISOString(), data: { email_id: "nope", message_id: "<x@y>" } });
		const headers = sign("msg_3", payload);
		assert.equal((await post("/api/webhooks/resend", payload, headers)).status, 503);
		assert.equal((await post("/api/webhooks/resend", payload, headers)).status, 503); // not swallowed as duplicate
	});

	await t.test("webhook: old email.sent for unknown email_id → 200, so Resend does not disable the endpoint", async () => {
		const old = new Date(Date.now() - 11 * 60_000).toISOString();
		for (const [i, created_at] of [old, ""].entries()) {
			const payload = JSON.stringify({ type: "email.sent", created_at, data: { email_id: "nope", message_id: "<x@y>" } });
			const r = await post("/api/webhooks/resend", payload, sign("msg_old_" + i, payload));
			assert.deepEqual(r, { status: 200, text: "ignored, unknown email_id" });
		}
	});
});
