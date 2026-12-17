// opencode-claude-voice: dictation in the OpenCode V2 terminal UI.
// Audio goes to the speech service Claude Code uses, with the claude.ai login
// Claude Code keeps on this machine. Text appears in the prompt as you speak
// and is never sent for you unless autoSubmit is on.
//
//   hold space          dictate while held; release to finish
//   alt+v               start dictation; again to finish
//   /voice              turn voice on or off (also /voice on, /voice off); the choice is remembered
//   /voice-cancel       stop and take the dictated text back out
//
// Options (cli.json -> plugins[].options):
//   language       dictation language code, default "en"
//   keybind        start/finish key, default "alt+v"
//   cancelKeybind  cancel key, default none
//   holdSpace      hold the spacebar to dictate, default true
//   device         input device: a number from `rec.exe --list` on Windows, an ALSA name from
//                  `rec --list` on Linux; default is the system default
//   autoSubmit     send the prompt when dictation finishes, default false
//   claudePath     Claude Code executable, default "claude"
//   recordCommand  array: a command that writes raw PCM s16le 16 kHz mono to stdout
//                  (replaces the bundled recorder)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startDictation } from "./lib/dictation.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REC = path.join(HERE, "bin", process.platform === "win32" ? "rec.exe" : "rec");
// The plugin folder can be read-only (a system package), so the log lives in the user's state folder.
const STATE_DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "opencode-claude-voice");
const LOG = path.join(STATE_DIR, "voice.log");
const MAX_RECORD_MS = 10 * 60 * 1000;
// A held spacebar reaches the terminal as key repeats: measured as one press, a gap of about
// 490 ms, then a press every 26-36 ms. There is no release event, so release is the repeats stopping.
const HOLD_REPEAT_MS = 70;   // presses closer together than this are key repeats
const HOLD_STREAK = 3;       // presses in a row that count as a hold
const HOLD_RELEASE_MS = 180; // no repeat for this long means the key was released

function makeLog() {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch {}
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
    child.stdin.on("error", () => {});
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
    const holdEnabled = options.holdSpace !== false;
    // The on/off switch set by /voice. Kept in OpenCode's plugin storage, so it survives restarts.
    const [settings, updateSettings] = context.storage.store("settings", { initial: { enabled: true } });
    const voiceOn = () => settings.enabled !== false;

    let active;    // current dictation
    let finishing = false;
    let timer;
    let disposed = false;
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
      if (context.keymap.mode.current() !== "base") return undefined;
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

    function toggle() {
      if (active) { finish(); return; }
      if (!voiceOn()) { toast("Voice is off. /voice on turns it on.", "warning"); return; }
      start();
    }

    // /voice, /voice on, /voice off
    async function setSwitch(input) {
      const word = String(input ?? "").trim().toLowerCase();
      if (word && !["on", "off"].includes(word)) { toast("Use /voice on or /voice off.", "warning"); return; }
      const next = word ? word === "on" : !voiceOn();
      if (!next && active) cancel();
      try {
        await updateSettings((draft) => { draft.enabled = next; });
      } catch (err) {
        log(`could not save the switch: ${err.message}`);
        toast(`Could not save the setting: ${err.message}`, "error", 6000);
        return;
      }
      log(`voice ${next ? "on" : "off"}`);
      toast(next ? `Voice on. ${holdEnabled ? "Hold space" : toggleKey} to dictate.` : "Voice off.", "info", 2500);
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
      if (!voiceOn()) return false;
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

    // Keys: only while the prompt has the keyboard.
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
          run: () => toggle(),
        },
      ],
      bindings: ["claude-voice.toggle", ...(holdEnabled ? ["claude-voice.hold"] : [])],
    }));

    // Slash commands: slash completion runs in its own keymap mode, so these are registered globally.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "claude-voice.switch",
          title: "Voice: turn on or off",
          description: "Turn voice dictation on or off (/voice on, /voice off)",
          group: "Voice",
          palette: true,
          slash: { name: "voice", arguments: true },
          run: (input) => setSwitch(input),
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
      bindings: ["claude-voice.cancel"],
    }));

    log(`loaded (opencode ${context.app?.version ?? "?"}, ${process.platform}, key ${toggleKey}, hold space ${holdEnabled ? "on" : "off"}, voice ${voiceOn() ? "on" : "off"})`);

    return () => {
      log("disposed");
      disposed = true;
      const dictation = active;
      clear();
      if (dictation) dictation.cancel();
    };
  },
};
