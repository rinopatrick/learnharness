import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, parseColorChange, parseImageScaleChange, parseSettings, parseShowQuestionChange, storedSettings,
  type Settings } from "./settings.ts";
import { acceptedPoseKeys } from "./poses.ts";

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

/** The backend stores preferences only. Editable drawings never leave window memory. */
export function activate(ctx: PluginBackendContext): () => void {
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings = readSettingsWithRecovery(file);
  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) throw new Error("Drawing Pad is disabled.");
  };
  const get = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
  const poses = ctx.handle("get-session-poses", input => {
    assertActive();
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !("sessionId" in input) || typeof input.sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(input.sessionId))
      throw new Error("Expected a valid sessionId.");
    const record = ctx.learning.getSession(input.sessionId);
    return { sessionId: input.sessionId, poses: record?.kind === "practice" ? acceptedPoseKeys(record.messages) : [] };
  });
  const persist = (change: Partial<Omit<Settings, "revision">>) => {
    assertActive();
    const next = { ...settings, ...change, revision: settings.revision + 1 };
    if (next.darkInkColor === settings.darkInkColor && next.lightInkColor === settings.lightInkColor &&
      next.imageScale === settings.imageScale && next.showQuestion === settings.showQuestion) return { ...settings };
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
    writeRollingBackup(file);
    atomicWriteSync(file, JSON.stringify(storedSettings(next)) + "\n");
    settings = next;
    ctx.events.emit("settings-changed", { ...settings });
    return { ...settings };
  };
  const set = ctx.handle("set-ink-color", input => { assertActive(); return persist(parseColorChange(input)); });
  const scale = ctx.handle("set-image-scale", input => { assertActive(); return persist({ imageScale: parseImageScaleChange(input) }); });
  const question = ctx.handle("set-show-question", input => { assertActive(); return persist({ showQuestion: parseShowQuestionChange(input) }); });
  return () => {
    if (disposed) return;
    disposed = true;
    get(); set(); scale(); question(); poses();
  };
}
