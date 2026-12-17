// opencode-claude-voice: dictation in the OpenCode V2 terminal UI.
// Audio goes to the speech service Claude Code uses, with the claude.ai login
// Claude Code keeps on this machine. Text appears in the prompt as you speak
// and is never sent for you unless autoSubmit is on.
//
//   hold space          dictate while held; release to finish
//   alt+v or /voice     start dictation; again to finish
//   /voice-cancel       stop and take the dictated text back out
//
// Options (cli.json -> plugins[].options):
//   language       dictation language code, default "en"
//   keybind        start/finish key, default "alt+v"
//   cancelKeybind  cancel key, default none
//   holdSpace      hold the spacebar to dictate, default true
//   device         input device number from `bin\rec.exe --list`, default system default
//   autoSubmit     send the prompt when dictation finishes, default false
//   claudePath     Claude Code executable, default "claude"
//   recordCommand  array: a command that writes raw PCM s16le 16 kHz mono to stdout
//                  (replaces bin\rec.exe; needed on anything but Windows)
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startDictation } from "./lib/dictation.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REC = path.join(HERE, "bin", "rec.exe");
const LOG = path.join(HERE, "voice.log");
const MAX_RECORD_MS = 10 * 60 * 1000;
// A held spacebar reaches the terminal as key repeats: measured here as one press, a gap of about
// 490 ms, then a press every 26-36 ms. There is no release event, so release is the repeats stopping.
const HOLD_REPEAT_MS = 70;   // presses closer together than this are key repeats
const HOLD_STREAK = 3;       // presses in a row that count as a hold
const HOLD_RELEASE_MS = 180; // no repeat for this long means the key was released

function makeLog() {
  try { if (fs.statSync(LOG).size > 512 * 1024) fs.truncateSync(LOG, 0); } catch {}
  return (line) => {
    try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`); } catch {}
  };
}

function recorder(options, log, onFail) {
  const custom = Array.isArray(options.recordCommand) && options.recordCommand.length > 0;
  const command = custom ? options.recordCommand[0] : REC;
  const args = custom ? options.recordCommand.slice(1)
    : (options.device === undefined || options.device === null ? [] : ["--device", String(options.device)]);
  return () => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    let stopping = false;
    const closed = new Promise((resolve) => child.once("close", resolve));
    child.stderr.on("data", (c) => { stderr += c; });
    child.once("error", (err) => { log(`recorder failed to start: ${err.message}`); onFail(`Could not start the recorder: ${err.message}`); });
    child.once("exit", (code) => {
      if (!stopping && code !== 0) { log(`recorder exited ${code}: ${stderr.trim()}`); onFail(`Recorder stopped: ${stderr.trim() || `exit ${code}`}`); }
    });
    return {
      onData(cb) { child.stdout.on("data", cb); },
      stop() {
        stopping = true;
        try { child.stdin.end(); } catch {}
        if (custom) { try { child.kill(); } catch {} }
        return Promise.race([closed, new Promise((r) => setTimeout(r, 1500))]).then(() => { try { child.kill(); } catch {} });
      },
      kill() { stopping = true; try { child.kill(); } catch {} },
    };
  };
}

export default {
  id: "tkirkland.claude-voice",
  setup(context) {
    const options = context.options || {};
    const log = makeLog();
    const toggleKey = typeof options.keybind === "string" ? options.keybind : "alt+v";
    const cancelKey = typeof options.cancelKeybind === "string" ? options.cancelKeybind : false;
    let active;    // current dictation
    let finishing = false;
    let timer;
    let disposed = false;
    const holdEnabled = options.holdSpace !== false;
    let lastSpace = 0;
    let streak = 0;
    let holding = false;
    let releaseTimer;

    const toast = (message, variant = "info", duration = 2500) => {
      if (!disposed) context.ui.toast.show({ title: "Voice", message, variant, duration });
    };
    const render = () => {
      try { context.renderer.requestRender(); }
      catch (err) { log(`redraw request failed: ${err.message}`); }
    };

    function promptEditor() {
      const input = context.renderer.currentFocusedRenderable;
      const route = context.ui.router.current();
      if (!["home", "session"].includes(route.type)) return undefined;
      if (!input || !input.focused || input.isDestroyed || typeof input.insertText !== "function") return undefined;
      return input;
    }

    function clear() {
      clearTimeout(timer);
      clearTimeout(releaseTimer);
      holding = false;
      active = undefined;
      finishing = false;
    }

    function fail(message) {
      const current = active;
      clear();
      if (current) current.cancel();
      toast(message, "error", 6000);
    }

    function start(held = false) {
      const editor = promptEditor();
      if (!editor) { toast("Put the cursor in the prompt first.", "warning"); return; }
      log(held ? "start (hold)" : "start");
      const dictation = startDictation({
        editor,
        language: typeof options.language === "string" ? options.language : "en",
        claudePath: typeof options.claudePath === "string" ? options.claudePath : "claude",
        makeSource: recorder(options, log, (message) => { if (active === dictation) fail(message); }),
        log,
        requestRender: render,
        notify: (event) => {
          if (active !== dictation) return;
          if (event.type === "refreshing") toast("Renewing the Claude login, keep talking...", "info", 8000);
          if (event.type === "listening") toast(held ? "Listening. Release space to finish." : `Listening. ${toggleKey} to finish.`, "info", 2500);
        },
      });
      active = dictation;
      dictation.ready.catch((err) => { if (active === dictation) { log(`error: ${err.message}`); fail(err.message); } });
      timer = setTimeout(() => { if (active === dictation) finish(); }, MAX_RECORD_MS);
    }

    async function finish() {
      const dictation = active;
      if (!dictation || finishing) return;
      finishing = true;
      clearTimeout(timer);
      try {
        const result = await dictation.finish();
        if (active !== dictation) return;
        clear();
        if (!result.text) { toast(result.bytes < 8000 ? "No audio recorded." : "No speech detected.", "warning"); return; }
        if (!result.placed) { toast("The prompt changed during dictation, so the last words were not added.", "warning", 5000); return; }
        if (options.autoSubmit === true) context.keymap.dispatch("prompt.submit");
      } catch (err) {
        if (active !== dictation) return;
        log(`error: ${err.message}`);
        clear();
        toast(err.message, "error", 6000);
      }
    }

    function cancel() {
      const dictation = active;
      if (!dictation) return;
      clear();
      dictation.cancel();
      toast("Dictation cancelled.", "info", 1500);
    }

    function release() {
      holding = false;
      log("hold released");
      if (active) finish();
    }

    // Every space press in the prompt comes through here. Returning false lets the space type as usual.
    function onSpace() {
      const now = Date.now();
      if (holding) {
        // Still held: swallow the repeat and push the release deadline out.
        clearTimeout(releaseTimer);
        releaseTimer = setTimeout(release, HOLD_RELEASE_MS);
        return undefined;
      }
      streak = now - lastSpace < HOLD_REPEAT_MS ? streak + 1 : 1;
      lastSpace = now;
      if (streak < HOLD_STREAK || active) return false;
      const editor = promptEditor();
      if (!editor) return false;
      // Take back the spaces the earlier presses of this hold typed.
      if (typeof editor.plainText === "string" && typeof editor.cursorOffset === "number" && typeof editor.deleteCharBackward === "function") {
        const text = editor.plainText;
        const at = editor.cursorOffset;
        let typed = 0;
        while (typed < streak - 1 && at - 1 - typed >= 0 && text[at - 1 - typed] === " ") typed++;
        for (let i = 0; i < typed; i++) editor.deleteCharBackward();
      }
      streak = 0;
      start(true);
      if (!active) return undefined;
      holding = true;
      releaseTimer = setTimeout(release, HOLD_RELEASE_MS);
      return undefined;
    }

    context.keymap.layer(() => ({
      priority: 10,
      commands: [
        ...(holdEnabled ? [{
          id: "claude-voice.hold",
          title: "Voice: hold to dictate",
          group: "Voice",
          bind: "space",
          run: () => onSpace(),
        }] : []),
        {
          id: "claude-voice.toggle",
          title: "Voice: start or finish dictation",
          group: "Voice",
          bind: toggleKey,
          palette: true,
          slash: { name: "voice" },
          run: () => { if (active) finish(); else start(); },
        },
        {
          id: "claude-voice.cancel",
          title: "Voice: cancel dictation",
          group: "Voice",
          bind: cancelKey,
          palette: true,
          slash: { name: "voice-cancel" },
          run: () => cancel(),
        },
      ],
      bindings: ["claude-voice.toggle", "claude-voice.cancel", ...(holdEnabled ? ["claude-voice.hold"] : [])],
    }));

    log(`loaded (opencode ${context.app?.version ?? "?"}, key ${toggleKey}, hold space ${holdEnabled ? "on" : "off"})`);

    return () => {
      log("disposed");
      disposed = true;
      const dictation = active;
      clear();
      if (dictation) dictation.cancel();
    };
  },
};
