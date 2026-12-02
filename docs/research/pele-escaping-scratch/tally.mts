import { readFileSync } from "node:fs";
const d = JSON.parse(readFileSync(new URL("./probe-results.json", import.meta.url), "utf8"));
const ok = d.results.filter(r => r.ok);
const withFindings = ok.filter(r => r.findings.length);
const badIds = ok.flatMap(r => r.badIds);
const types = new Set(ok.map(r => r.name.split("|")[0].split(".")[0]));
console.log({ okRenders: ok.length, errors: d.err, rendersWithAnyFinding: withFindings.length, distinctBadIds: [...new Set(badIds)], templateFamilies: [...types].join(",") });
