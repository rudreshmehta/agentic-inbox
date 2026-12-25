// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { replace } from "react-router";
import type { Route } from "./+types/mailbox-index";

// In the browser, not on the server: public/sw.js reads a server redirect as an ended session.
export function clientLoader({ params }: Route.ClientLoaderArgs) {
	return replace(`/mailbox/${params.mailboxId}/emails/inbox`);
}

export default function MailboxIndexRoute() {
	return null;
}
