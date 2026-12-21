import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDraftText } from "./draft-format.ts";

const P = '<p style="margin:0 0 1em">';

test("paragraphs and line breaks", () => {
	assert.equal(formatDraftText("Hi Sam,\n\nLine one\nline two"), `${P}Hi Sam,</p>\n${P}Line one<br>line two</p>`);
});

test("bold and italic", () => {
	assert.equal(formatDraftText("Due **Friday, Jan 9** and *please* confirm"), `${P}Due <strong>Friday, Jan 9</strong> and <em>please</em> confirm</p>`);
});

test("lists, with intro line and no blank line", () => {
	assert.equal(
		formatDraftText("We need:\n- 6 chairs\n- 2 desks\n\n1. Order\n2. Pay"),
		`${P}We need:</p>\n<ul style="margin:0 0 1em;padding-left:1.5em"><li>6 chairs</li><li>2 desks</li></ul>\n<ol style="margin:0 0 1em;padding-left:1.5em"><li>Order</li><li>Pay</li></ol>`,
	);
});

test("HTML is escaped, so the model cannot inject tags", () => {
	assert.equal(formatDraftText('<img src=x onerror=alert(1)> **<b>x</b>**'), `${P}&lt;img src=x onerror=alert(1)&gt; <strong>&lt;b&gt;x&lt;/b&gt;</strong></p>`);
});

test("plain asterisks, snake_case and URLs stay as they are", () => {
	assert.equal(formatDraftText("5 * 3 * 2 = 30, see https://x.com/a_b_c"), `${P}5 * 3 * 2 = 30, see https://x.com/a_b_c</p>`);
});
