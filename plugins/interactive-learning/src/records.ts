import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function missing(error: unknown) {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

function replace(file: string, text: string) {
	const tmp = file + "." + randomUUID() + ".tmp";
	const fd = openSync(tmp, "wx", 0o600);
	try {
		try {
			writeFileSync(fd, text);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, file);
	} finally {
		try { unlinkSync(tmp); } catch (error) { if (!missing(error)) throw error; }
	}
}

export interface RecordEntry<T> {
	version: 1;
	revision: number;
	value: T;
}

// Synchronous read/check/replace keeps the whole transaction in one turn of
// the plugin backend. A failed recovery never authorizes a fresh overwrite.
export function record<T>(directory: string, name: string, valid: (value: unknown) => value is T) {
	if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid record name.");
	const file = join(directory, name + ".json");
	const backup = file + ".bak";
	function read(): RecordEntry<T> | undefined {
		let damaged = false;
		for (const path of [file, backup]) {
			let text: string;
			try { text = readFileSync(path, "utf8"); }
			catch (error) { if (missing(error)) continue; throw error; }
			let entry: RecordEntry<T>;
			try { entry = JSON.parse(text); }
			catch { damaged = true; continue; }
			if (entry?.version != null && entry.version !== 1) throw new Error("Unsupported record version.");
			if (entry?.version === 1 && Number.isSafeInteger(entry.revision) && entry.revision > 0 && valid(entry.value)) {
				return entry;
			}
			damaged = true;
		}
		if (damaged) throw new Error("Could not recover the saved record. Your files are unchanged.");
	}
	function write(revision: number, value: T): RecordEntry<T> {
		if (!valid(value)) throw new Error("Invalid module data.");
		const current = read();
		if ((current?.revision ?? 0) !== revision) throw new Error("Progress changed. Reopen the module to load the latest save.");
		const next = { version: 1, revision: revision + 1, value } as const;
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		replace(backup, JSON.stringify(current ?? next));
		replace(file, JSON.stringify(next));
		return next;
	}
	return { read, write };
}
