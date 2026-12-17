// Ties one recording to one speech session and one prompt editor.
import { accessToken, claudeVersion } from "./auth.js";
import { openSession } from "./session.js";
import { createLiveInsert } from "./live.js";

// makeSource() returns { onData(cb), stop(): Promise, kill() } producing PCM s16le 16 kHz mono.
export function startDictation({ editor, language, claudePath, makeSource, notify = () => {}, log = () => {}, requestRender = () => {} }) {
  const live = createLiveInsert(editor);
  const pending = [];
  let session;
  let bytes = 0;
  let cancelled = false;

  const source = makeSource();
  source.onData((chunk) => {
    if (bytes === 0) notify({ type: "listening" });
    bytes += chunk.length;
    if (session) session.sendAudio(chunk);
    else pending.push(chunk);
  });

  const ready = (async () => {
    const version = await claudeVersion(claudePath);
    let token = await accessToken({ claudePath, log, onRefresh: () => notify({ type: "refreshing" }) });
    for (let attempt = 0; ; attempt++) {
      const s = openSession({
        token, version, language, log,
        onText: (text) => {
          if (cancelled) return;
          live.update(text);
          requestRender();
        },
      });
      try {
        await s.opened;
        for (const chunk of pending.splice(0)) s.sendAudio(chunk);
        session = s;
        log(`session open (attempt ${attempt + 1})`);
        return s;
      } catch (err) {
        // A 401 with a token the file says is valid: Claude Code may have renewed it since we read it.
        if (err.status === 401 && attempt === 0) {
          const again = await accessToken({ claudePath, log });
          if (again !== token) { token = again; continue; }
        }
        throw err;
      }
    }
  })();
  ready.catch(() => {});

  return {
    ready,
    live: live.live,
    // Stop recording, wait for the last text and leave it in the prompt.
    async finish() {
      await source.stop();
      let text;
      try {
        const s = await ready;
        text = (await s.finish()).trim();
      } catch (err) {
        live.remove();
        requestRender();
        throw err;
      }
      const placed = live.commit(text);
      requestRender();
      log(`finished: ${bytes} bytes audio, ${text.length} chars, placed=${placed}`);
      return { text, placed, bytes };
    },
    // Stop and take the dictated text back out of the prompt.
    cancel() {
      cancelled = true;
      source.kill();
      live.remove();
      requestRender();
      ready.then((s) => s.abort(), () => {});
      log("cancelled");
    },
  };
}
