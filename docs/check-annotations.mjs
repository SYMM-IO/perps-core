// Check the published annotation data against the pages and renderer.
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const root = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.join(root, "assets/docs-annotation-data.js");
const data = fs.readFileSync(dataPath, "utf8");
const engine = fs.readFileSync(path.join(root, "assets/docs-annotations.js"), "utf8");
const sandbox = { window: {} };
runInNewContext(data, sandbox, { filename: dataPath });
const recordsByPage = sandbox.window.__DOC_ANNOTATION_RECORDS__;
if (!recordsByPage || typeof recordsByPage !== "object" || Array.isArray(recordsByPage)) {
	throw new Error("Missing or invalid annotation data");
}

const issues = [];
const ids = new Set();
const norm = text => text.replace(/\s+/g, " ").trim();
const forms = new Set(["highlight", "underline", "note", "circle"]);

function fileFor(key) {
	if (key === "index" || key === "deployment-guide") return `${key}.html`;
	const match = /^(v\d+\.\d+\.\d+)\/([\w-]+)$/.exec(key);
	if (!match) return null;
	const [, version, slug] = match;
	return slug === "index" ? `${version}/index.html` : `${version}/pages/${slug}.html`;
}

for (const [key, records] of Object.entries(recordsByPage)) {
	const file = fileFor(key);
	if (!file || !fs.existsSync(path.join(root, file))) {
		issues.push(`${key}: page missing`);
		continue;
	}
	if (!Array.isArray(records) || !records.length) {
		issues.push(`${key}: expected a nonempty list of annotations`);
		continue;
	}
	const html = fs.readFileSync(path.join(root, file), "utf8");
	const dom = new JSDOM(html, { url: `http://127.0.0.1:4173/${file}`, runScripts: "outside-only" });
	const d = dom.window.document;
	for (const record of records) {
		for (const field of ["id", "sourceQuote", record.form === "note" ? "note" : "targetQuote"]) {
			if (typeof record[field] !== "string" || !record[field].trim()) issues.push(`${key}/${record.id}: missing ${field}`);
		}
		if (ids.has(record.id)) issues.push(`Duplicate id: ${record.id}`);
		ids.add(record.id);
		if (!forms.has(record.form)) issues.push(`${record.id}: unknown form`);
		for (const link of record.links || []) {
			if (!record.note?.includes(link.label)) issues.push(`${record.id}: note link label missing`);
			const url = new URL(link.href, dom.window.location.href);
			if (url.origin !== dom.window.location.origin) {
				issues.push(`${record.id}: annotation link is not local`);
				continue;
			}
			const targetFile = path.join(root, url.pathname);
			if (!fs.existsSync(targetFile)) issues.push(`${record.id}: link file missing`);
			else if (
				url.hash &&
				!new JSDOM(fs.readFileSync(targetFile, "utf8")).window.document.getElementById(decodeURIComponent(url.hash.slice(1)))
			)
				issues.push(`${record.id}: link fragment missing`);
		}
	}
	const article = d.querySelector(".doc-article");
	const before = article && norm(article.textContent);
	const codeBefore = [...d.querySelectorAll("pre")].map(node => node.textContent);
	dom.window.eval(data);
	dom.window.eval(engine);
	const errors = JSON.parse(d.body.dataset.annotationsErrors || "[]");
	issues.push(...errors.map(error => `${key}/${error.id}: ${error.reason}`));
	if (+d.body.dataset.annotationsCount !== records.length) issues.push(`${key}: applied/expected mismatch`);
	for (const record of records.filter(record => record.form !== "note")) {
		const marked = [...d.querySelectorAll("span[data-annotation-id]")]
			.filter(node => node.dataset.annotationId === record.id)
			.map(node => node.textContent)
			.join("");
		if (norm(marked) !== norm(record.targetQuote)) issues.push(`${record.id}: marked glyphs do not equal complete target`);
	}
	const count = d.querySelectorAll("[data-annotation-id]").length;
	dom.window.eval(engine);
	if (d.querySelectorAll("[data-annotation-id]").length !== count) issues.push(`${key}: duplicate application`);
	d.querySelectorAll(".doc-annotation-note").forEach(node => node.remove());
	if (article && norm(article.textContent) !== before) issues.push(`${key}: original prose changed`);
	if (JSON.stringify(codeBefore) !== JSON.stringify([...d.querySelectorAll("pre")].map(node => node.textContent)))
		issues.push(`${key}: copyable code changed`);
	dom.window.close();
}
if (issues.length) {
	console.error(issues.join("\n"));
	process.exit(1);
}
console.log(
	JSON.stringify({
		annotatedPages: Object.keys(recordsByPage).length,
		annotations: ids.size,
		anchors: "unique",
		links: "valid",
		proseAndCode: "preserved",
		idempotent: true,
	}),
);
