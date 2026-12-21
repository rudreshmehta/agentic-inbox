// Ovalis Mail service worker. Its only job: make the app installable (PWA) and
// show a short message instead of the browser error page when the phone is offline.
// It caches nothing: every request still goes to the network (Cloudflare Access).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
	if (event.request.mode !== "navigate") return;
	event.respondWith(
		fetch(event.request).catch(
			() =>
				new Response(
					'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title><body style="font-family:sans-serif;padding:2em;text-align:center"><h2>You are offline</h2><p>Connect to the internet, then reload.</p><button onclick="location.reload()">Reload</button></body>',
					{ headers: { "content-type": "text/html; charset=utf-8" } },
				),
		),
	);
});
