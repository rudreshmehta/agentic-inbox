// Run with: node --test tests/sw.test.mjs
// public/sw.js decides what a page load shows when the Cloudflare Access session has ended.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

/** Runs one request through the service worker. Returns undefined when the browser handles it itself. */
async function run(path, fetchResult, { mode = "navigate", onLine = true } = {}) {
	const listeners = {};
	const self = { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting() {}, clients: {}, navigator: { onLine } };
	vm.runInNewContext(source, { self, Response, URL, fetch: async () => { if (fetchResult instanceof Error) throw fetchResult; return fetchResult; } });
	let answer;
	listeners.fetch({ request: { mode, url: `https://mail.example.com${path}` }, respondWith: (p) => { answer = p; } });
	return answer;
}
const redirect = { type: "opaqueredirect", status: 0 };

test("ended session: shows our sign-in page instead of the redirect to the login pages", async () => {
	const res = await run("/", redirect);
	assert.equal(res.status, 200);
	const html = await res.text();
	assert.match(html, /window\.open\("\/signin"/);
	assert.match(html, /href="\/signin"/); // way out when pop-ups are blocked
});

test("the login itself is never intercepted, else nobody could sign in", async () => {
	for (const path of ["/signin", "/cdn-cgi/access/authorized?nonce=x", "/cdn-cgi/access/logout"]) assert.equal(await run(path, redirect), undefined, path);
});

test("normal pages pass through; non-navigation requests are ignored", async () => {
	const page = new Response("app");
	assert.equal(await run("/", page), page);
	assert.equal(await run("/api/v1/config", redirect, { mode: "cors" }), undefined);
});

test("failed load says offline only when the device is offline", async () => {
	assert.match(await (await run("/", new TypeError("x"), { onLine: false })).text(), /You are offline/);
	const html = await (await run("/", new TypeError("x"))).text();
	assert.doesNotMatch(html, /You are offline/);
	assert.match(html, /did not load/);
});
