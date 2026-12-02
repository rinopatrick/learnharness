import { readFileSync } from "node:fs";
const data = JSON.parse(readFileSync(new URL("./probe-results.json", import.meta.url), "utf8"));
const want = process.argv.slice(2);
const seen = new Set<string>();
for (const r of data.results) {
	if (r.ok || r.mode !== "ssr") continue;
	const t = r.name.split("|")[0];
	if (want.length && !want.some((w) => r.name.startsWith(w))) continue;
	const key = t + "::" + r.error;
	if (seen.has(key)) continue;
	seen.add(key);
	console.log(`${r.name}: ${r.error}`);
}
