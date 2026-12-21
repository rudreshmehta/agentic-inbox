/**
 * Turn an AI draft written as plain text with light markdown into safe email HTML.
 * Supported: **bold**, *italic*, "- " / "* " bullet lists, "1. " numbered lists,
 * blank line = new paragraph. Everything is HTML-escaped first, so the model
 * cannot inject tags; only the tags below are ever produced.
 */
const P = '<p style="margin:0 0 1em">';
const LIST_STYLE = ' style="margin:0 0 1em;padding-left:1.5em"';
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

function escape(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function inline(text: string): string {
	return escape(text)
		.replace(/\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "$1<em>$2</em>");
}

/**
 * Remove trailing lines that repeat the mailbox signature (name, title, contact line).
 * The app adds the signature block itself, so the model must not sign. Whole lines only,
 * compared without case and punctuation; stops at the first line that is not a signature line.
 */
export function stripSignatureEcho(text: string, signatureLines: string[]): string {
	// Keep "@" and dots inside words (addresses, domains); drop all other punctuation.
	const norm = (s: string) =>
		s.toLowerCase().replace(/\.(?![\p{L}\p{N}])/gu, " ").replace(/[^\p{L}\p{N}@.]+/gu, " ").trim();
	const known = new Set(signatureLines.map(norm).filter(Boolean));
	if (!known.size) return text;
	const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
	while (lines.length && known.has(norm(lines[lines.length - 1]))) lines.pop();
	return lines.join("\n").trimEnd();
}

export function formatDraftText(text: string): string {
	if (!text) return "";
	const out: string[] = [];
	let para: string[] = [];
	let list: { tag: "ul" | "ol"; items: string[] } | null = null;

	const flushPara = () => {
		if (para.length) out.push(`${P}${para.join("<br>")}</p>`);
		para = [];
	};
	const flushList = () => {
		if (list) out.push(`<${list.tag}${LIST_STYLE}>${list.items.map((i) => `<li>${i}</li>`).join("")}</${list.tag}>`);
		list = null;
	};

	for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
		const bullet = line.match(BULLET);
		const numbered = bullet ? null : line.match(NUMBERED);
		if (bullet || numbered) {
			const tag = bullet ? "ul" : "ol";
			flushPara();
			if (list && list.tag !== tag) flushList();
			list ??= { tag, items: [] };
			list.items.push(inline((bullet ?? numbered)![1]));
		} else if (!line.trim()) {
			flushPara();
			flushList();
		} else {
			flushList();
			para.push(inline(line.trim()));
		}
	}
	flushPara();
	flushList();
	return out.join("\n");
}
