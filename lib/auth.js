// Reads the claude.ai login that Claude Code keeps on this machine.
// This file never refreshes or rewrites the login itself: when the access token
// has expired it runs Claude Code once (`claude -p`), which renews it, and then
// reads the file again. That keeps Claude Code the only writer of the file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const CRED_PATH = path.join(os.homedir(), ".claude", ".credentials.json");

function readLogin() {
  let file;
  try { file = JSON.parse(fs.readFileSync(CRED_PATH, "utf8")); }
  catch { throw new Error(`No Claude Code login found (${CRED_PATH}). Run \`claude\` and /login.`); }
  const oauth = file.claudeAiOauth;
  if (!oauth || !oauth.accessToken) throw new Error("No claude.ai login found. Run `claude` and /login.");
  return { token: oauth.accessToken, expiresAt: Number(oauth.expiresAt) || 0 };
}

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(command, args, { cwd: os.tmpdir(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch (err) { resolve({ ok: false, out: String(err.message) }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (c) => { out += c; });
    child.once("error", (err) => { clearTimeout(timer); resolve({ ok: false, out: String(err.message) }); });
    child.once("exit", (code) => { clearTimeout(timer); resolve({ ok: code === 0, out: out.trim() }); });
  });
}

let versionPromise;
export function claudeVersion(claudePath = "claude") {
  versionPromise ??= run(claudePath, ["--version"], 15000).then((r) => {
    const m = r.out.match(/\d+\.\d+\.\d+/);
    return m ? m[0] : "2.1.347";
  });
  return versionPromise;
}

let refreshing;
export async function accessToken({ claudePath = "claude", onRefresh, log = () => {} } = {}) {
  const login = readLogin();
  if (login.expiresAt > Date.now() + 60000) return login.token;
  onRefresh?.();
  log("login expired; running Claude Code to renew it");
  refreshing ??= run(claudePath, ["-p", "ok", "--model", "haiku"], 60000).finally(() => { refreshing = undefined; });
  const result = await refreshing;
  const after = readLogin();
  if (after.expiresAt > Date.now() + 60000) { log("login renewed"); return after.token; }
  log(`login not renewed (claude ok=${result.ok})`);
  throw new Error("Claude login has expired and Claude Code did not renew it. Run `claude` and /login.");
}
