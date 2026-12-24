import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, FAMILIES, INSTRUCTIONS, parseChange, parseSettings, type Settings } from "./contract.ts";

function atomicWriteSync(file: string, content: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temporary = path.join(dir, `.settings-${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temporary, { force: true });
  }
}

function writeRollingBackup(file: string): void {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
    parseSettings(JSON.parse(raw));
  } catch { return; }
  const backup = `${file}.bak`;
  const bakStat = fs.lstatSync(backup, { throwIfNoEntry: false });
  if (bakStat?.isSymbolicLink()) fs.unlinkSync(backup);
  const fd = fs.openSync(backup, "w", 0o600);
  try { fs.writeFileSync(fd, raw, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function quarantineCorrupt(file: string, raw: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const hash = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 8);
  for (let attempt = 0; attempt < 5; attempt++) {
    const dest = `${file}.corrupt-${stamp}-${hash}${attempt === 0 ? "" : `-${attempt}`}`;
    try {
      const fd = fs.openSync(dest, "wx", 0o600);
      try { fs.writeFileSync(fd, raw, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      return;
    }
  }
}

function readSettingsWithRecovery(file: string): Settings {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { ...DEFAULT_SETTINGS };
  }
  try {
    return parseSettings(JSON.parse(raw));
  } catch (error) {
    const backup = `${file}.bak`;
    const bakStat = fs.lstatSync(backup, { throwIfNoEntry: false });
    if (bakStat && !bakStat.isSymbolicLink() && bakStat.isFile()) {
      try {
        const bakRaw = fs.readFileSync(backup, "utf8");
        const recovered = parseSettings(JSON.parse(bakRaw));
        quarantineCorrupt(file, raw);
        atomicWriteSync(file, bakRaw);
        return recovered;
      } catch { /* fall through to original error */ }
    }
    throw error;
  }
}

export function activate(ctx: PluginBackendContext): () => void {
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings = readSettingsWithRecovery(file);
  const instructionDisposers: (() => void)[] = [];
  const updateInstructions = () => {
    instructionDisposers.splice(0).forEach(dispose => dispose());
    for (const family of FAMILIES) if (settings[family]) {
      instructionDisposers.push(ctx.registerInstructions({ agents: ["prober", "teacher", "practice"], text: INSTRUCTIONS[family] }));
    }
  };
  const assertActive = () => { if (ctx.signal.aborted) throw new Error("Rich code blocks is disabled."); };
  updateInstructions();
  const unregisterGet = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
  const nextRevision = () => {
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
    return settings.revision + 1;
  };
  const commit = (next: Settings, instructionsChanged = false) => {
    writeRollingBackup(file);
    atomicWriteSync(file, JSON.stringify(next) + "\n");
    settings = next;
    if (instructionsChanged) updateInstructions();
    ctx.events.emit("settings-changed", { ...settings });
    return { ...settings };
  };
  const unregisterSave = ctx.handle("set-family", input => {
    assertActive();
    const { family, enabled } = parseChange(input);
    if (settings[family] === enabled) return { ...settings };
    return commit({ ...settings, revision: nextRevision(), [family]: enabled }, true);
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    unregisterGet(); unregisterSave();
    instructionDisposers.splice(0).forEach(dispose => dispose());
  };
}
