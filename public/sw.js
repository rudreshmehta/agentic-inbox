// Ovalis Mail service worker. It makes the app installable (PWA) and answers a page load that
// cannot show the app. It caches nothing: every request goes to the network (Cloudflare Access).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const page = (title, body) =>
	new Response(
		`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ovalis Mail</title><body style="font-family:sans-serif;padding:2em;text-align:center"><h2>${title}</h2>${body}</body>`,
		{ headers: { "content-type": "text/html; charset=utf-8" } },
	);

const failedPage = () =>
	page(
		self.navigator.onLine ? "The page did not load" : "You are offline",
		'<p>Check the internet connection, then reload.</p><button onclick="location.reload()">Reload</button>',
	);

// The login pages work only once. If they load in this window, they stay in its history, and going
// back to them later shows "invalid state". So the login runs in its own window; this one waits.
const signInPage = () =>
	page(
		"Sign in to Ovalis Mail",
		`<p><button style="font-size:1.1em;padding:.6em 2em">Sign in</button></p><p><a href="/signin">Sign in in this window</a></p>
<script>
let win, timer;
const check = async () => {
	const res = await fetch("/api/v1/config", { redirect: "manual", cache: "no-store" }).catch(() => null);
	if (res && res.ok) { clearInterval(timer); if (win) win.close(); location.reload(); }
};
document.querySelector("button").onclick = () => {
	win = window.open("/signin", "_blank");
	if (!win) { location.href = "/signin"; return; }
	clearInterval(timer);
	timer = setInterval(check, 2000);
};
document.addEventListener("visibilitychange", check);
</script>`,
	);

self.addEventListener("fetch", (event) => {
	const { mode, url } = event.request;
	const { pathname } = new URL(url);
	// Never touch the login itself (/signin and the Access callback), or nobody can sign in.
	if (mode !== "navigate" || pathname === "/signin" || pathname.startsWith("/cdn-cgi/")) return;
	// The app sends no redirects of its own: a redirect here is Access, the session has ended.
	event.respondWith(fetch(event.request).then((res) => (res.type === "opaqueredirect" ? signInPage() : res), failedPage));
});
