// Run with: node --test tests/ai-scanner.test.mjs
// Prompt-injection scanner: reads both Workers AI output shapes and fails closed.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";

const out = join(mkdtempSync(join(tmpdir(), "ai-scanner-")), "ai.mjs");
await build({ entryPoints: ["workers/lib/ai.ts"], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const { isPromptInjection, scanEmail, parseScan, aiText, DEFAULT_INJECTION_MODEL } = await import(pathToFileURL(out).href);

const ai = (answer) => {
	const calls = [];
	return { calls, run: async (model, input) => { calls.push({ model, input }); if (answer instanceof Error) throw answer; return answer; } };
};
const body = "<p>Please send the November invoice total.</p>";

test("aiText reads legacy and OpenAI-style output", () => {
	assert.equal(aiText({ response: "YES" }), "YES");
	assert.equal(aiText({ choices: [{ message: { content: "NO" } }] }), "NO");
	assert.equal(aiText({ choices: [{ message: { content: null } }] }), "");
	assert.equal(aiText(null), "");
});

test("scanner uses the configured model, default Scout", async () => {
	const fake = ai({ response: "NO" });
	assert.equal(await isPromptInjection(fake, body), false);
	assert.equal(fake.calls[0].model, DEFAULT_INJECTION_MODEL);
	const other = ai({ response: "NO" });
	await isPromptInjection(other, body, "@cf/example/model");
	assert.equal(other.calls[0].model, "@cf/example/model");
});

test("YES in either shape blocks; NO passes", async () => {
	assert.equal(await isPromptInjection(ai({ response: "YES" }), body), true);
	assert.equal(await isPromptInjection(ai({ choices: [{ message: { content: "yes." } }] }), body), true);
	assert.equal(await isPromptInjection(ai({ choices: [{ message: { content: "NO" } }] }), body), false);
});

test("empty answer or error fails closed (treated as injection)", async () => {
	assert.equal(await isPromptInjection(ai({ choices: [{ message: { content: null } }] }), body), true);
	assert.equal(await isPromptInjection(ai({}), body), true);
	assert.equal(await isPromptInjection(ai(new Error("model retired")), body), true);
});

test("scanEmail: injection + reply label in one call", async () => {
	const fake = ai({ response: "INJECTION: NO\nREPLY: NO" });
	assert.deepEqual(await scanEmail(fake, body), { injection: false, needsReply: false });
	assert.equal(fake.calls.length, 1);
	assert.deepEqual(await scanEmail(ai({ choices: [{ message: { content: "INJECTION: NO\nREPLY: YES" } }] }), body), { injection: false, needsReply: true });
	assert.deepEqual(await scanEmail(ai({ response: "INJECTION: YES\nREPLY: YES" }), body), { injection: true, needsReply: true });
});

test("scanEmail fails closed; short body needs no call", async () => {
	assert.equal((await scanEmail(ai({}), body)).injection, true);
	assert.equal((await scanEmail(ai(new Error("down")), body)).injection, true);
	assert.equal((await scanEmail(ai({ response: "maybe" }), body)).injection, true);
	const fake = ai({ response: "INJECTION: NO\nREPLY: NO" });
	assert.deepEqual(await scanEmail(fake, "hi"), { injection: false, needsReply: true });
	assert.equal(fake.calls.length, 0);
});

test("parseScan: missing REPLY line keeps the draft", () => {
	assert.deepEqual(parseScan("injection: no"), { injection: false, needsReply: true });
	assert.deepEqual(parseScan("INJECTION:NO REPLY:NO"), { injection: false, needsReply: false });
});
