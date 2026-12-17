// End-to-end check of everything except the OpenCode UI itself: the same
// dictation code the plugin runs, fed from a WAV file (or the real microphone
// with --mic <seconds>), writing into a stand-in for the prompt editor.
//   node e2e.mjs sample.wav         live text into an empty prompt
//   node e2e.mjs sample.wav edit    the prompt is edited by hand mid-dictation
//   node e2e.mjs sample.wav cancel  dictation is cancelled half way
//   node e2e.mjs --mic 5            record the microphone for 5 seconds with the bundled recorder
//   node e2e.mjs --mic 5 cmd args   the same, recording with another command
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startDictation } from "../lib/dictation.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mic = process.argv[2] === "--mic";
const mode = mic ? "mic" : (process.argv[3] || "plain");

function fakeEditor(text, cursor) {
  const chars = Array.from(text);
  let at = cursor;
  return {
    focused: true, isDestroyed: false, edits: 0,
    get plainText() { return chars.join(""); },
    get cursorOffset() { return at; },
    set cursorOffset(v) { at = v; },
    insertText(t) { const add = Array.from(t); chars.splice(at, 0, ...add); at += add.length; this.edits++; },
    deleteCharBackward() { if (at === 0) return false; chars.splice(at - 1, 1); at--; this.edits++; return true; },
  };
}

function wavSource(file) {
  const wav = fs.readFileSync(file);
  const pcm = wav.subarray(wav.indexOf(Buffer.from("data")) + 8);
  return () => {
    let cb; let off = 0; let done;
    const finished = new Promise((r) => { done = r; });
    const tick = setInterval(() => {
      if (off >= pcm.length) { clearInterval(tick); done(); return; }
      cb?.(pcm.subarray(off, off + 1600)); off += 1600;
    }, 50);
    return { onData(f) { cb = f; }, stop: () => finished, kill() { clearInterval(tick); done(); } };
  };
}

function micSource() {
  return () => {
    const custom = process.argv.slice(4);
    const bundled = path.join(HERE, "..", "bin", process.platform === "win32" ? "rec.exe" : "rec");
    const child = spawn(custom[0] ?? bundled, custom.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    const closed = new Promise((r) => child.once("close", r));
    return { onData(f) { child.stdout.on("data", f); }, stop() { child.stdin.end(); return closed; }, kill() { child.kill(); } };
  };
}

const t0 = Date.now();
const log = (line) => console.log(`[${String(Date.now() - t0).padStart(6)}ms] ${line}`);
const editor = fakeEditor("fix this: tail", 9); // cursor right after "fix this:"
let updates = 0;

const dictation = startDictation({
  editor, language: "en", claudePath: "claude",
  makeSource: mic ? micSource() : wavSource(process.argv[2]),
  log, notify: (e) => log(`notify ${e.type}`),
  requestRender: () => { updates++; },
});

if (mode === "edit") setTimeout(() => { editor.cursorOffset = 0; editor.insertText("X"); log("hand edit made"); }, 4000);
if (mode === "cancel") {
  setTimeout(() => { log(`before cancel: ${JSON.stringify(editor.plainText)}`); dictation.cancel(); log(`after cancel:  ${JSON.stringify(editor.plainText)}`); setTimeout(() => process.exit(0), 2500); }, 5000);
} else {
  if (mic) await new Promise((r) => setTimeout(r, Number(process.argv[3] || 5) * 1000));
  try {
    const result = await dictation.finish();
    log(`result: ${JSON.stringify(result)}`);
    log(`prompt: ${JSON.stringify(editor.plainText)}`);
    log(`editor edits ${editor.edits}, render requests ${updates}`);
  } catch (err) { log(`FAILED: ${err.message}`); process.exitCode = 1; }
  setTimeout(() => process.exit(), 2000);
}
