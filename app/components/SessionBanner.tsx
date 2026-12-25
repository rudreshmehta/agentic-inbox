import { Button } from "@cloudflare/kumo";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SESSION_ENDED } from "~/services/api";

/** Shown when the Access session ends while the app is open. Keeps the page, so unsaved text is not lost. */
export default function SessionBanner() {
	const [ended, setEnded] = useState(false);
	const queryClient = useQueryClient();

	useEffect(() => {
		const onEnded = () => setEnded(true);
		window.addEventListener(SESSION_ENDED, onEnded);
		return () => window.removeEventListener(SESSION_ENDED, onEnded);
	}, []);

	useEffect(() => {
		if (!ended) return;
		const check = async () => {
			if (document.visibilityState !== "visible") return;
			const ok = await fetch("/api/v1/config", { redirect: "manual", cache: "no-store" }).then((r) => r.ok, () => false);
			if (!ok) return;
			setEnded(false);
			queryClient.invalidateQueries();
		};
		const timer = setInterval(check, 3000);
		document.addEventListener("visibilitychange", check);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", check);
		};
	}, [ended, queryClient]);

	if (!ended) return null;
	return (
		<div role="alert" className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 border-b border-kumo-line bg-kumo-base p-3 text-sm text-kumo-default shadow">
			Your session has ended.
			{/* Own window: login pages must not enter this window's history (see public/sw.js). */}
			<Button variant="primary" size="sm" onClick={() => window.open("/signin", "_blank")}>
				Sign in
			</Button>
		</div>
	);
}
