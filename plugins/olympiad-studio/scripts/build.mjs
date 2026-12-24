import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "dist");

try {
	if (fs.lstatSync(output).isSymbolicLink()) {
		throw new Error("Refusing to build into a symlinked dist directory.");
	}
	try {
		fs.lstatSync(path.join(output, "data"));
		throw new Error("Refusing to build over dist/data; preserve plugin data outside dist first.");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
} catch (error) {
	if (error.code !== "ENOENT") throw error;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = {
	absWorkingDir: root,
	bundle: true,
	target: "es2022",
	minify: true,
	legalComments: "eof",
	metafile: true,
};

const frontend = await build({
	...common,
	entryPoints: ["src/main.ts"],
	outfile: path.join(output, "main.js"),
	format: "esm",
	platform: "browser",
});

const backend = await build({
	...common,
	entryPoints: ["src/backend.ts"],
	outfile: path.join(output, "backend.cjs"),
	format: "cjs",
	platform: "node",
});

const licenses = new Map();
for (const result of [frontend, backend]) {
	for (const input of Object.keys(result.metafile.inputs)) {
		if (input.startsWith("src/")) continue;
		if (result !== frontend || !input.startsWith("node_modules/")) {
			throw new Error(`Unexpected runtime input: ${input}`);
		}
		const [, name] = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//u);
		if (licenses.has(name)) continue;
		const directory = path.join(root, "node_modules", name);
		const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
		const files = fs.readdirSync(directory).filter(file => /^(license|licence|copying)(\.|$)/i.test(file));
		if (!files.length) throw new Error(`Missing license for ${name}`);
		const texts = files.map(file => fs.readFileSync(path.join(directory, file), "utf8"));
		licenses.set(name, [`${name}@${pkg.version} (${pkg.license})`, ...texts].join("\n"));
	}
}
fs.writeFileSync(path.join(output, "THIRD-PARTY-LICENSES.txt"), [...licenses.values()].join("\n\n"));

for (const file of ["manifest.json", "README.md", "LICENSE"]) {
	fs.copyFileSync(path.join(root, file), path.join(output, file));
}
fs.copyFileSync(path.join(root, "src/styles.css"), path.join(output, "styles.css"));

console.log(`Built Olympiad Studio: ${output}`);
