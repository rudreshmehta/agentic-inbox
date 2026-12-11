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
const { isPromptInjection, aiText, DEFAULT_INJECTION_MODEL } = await import(pathToFileURL(out).href);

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
