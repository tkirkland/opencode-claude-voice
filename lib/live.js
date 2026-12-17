// Keeps the dictated text in the prompt editor in step with the transcript
// while the person is still speaking. It only uses the editor's own typing
// operations (insertText, deleteCharBackward), so OpenCode sees the changes the
// same way it sees keystrokes.
//
// The transcript from the service grows and is sometimes revised, so each
// update replaces only the part that changed. If the prompt is edited by hand
// during dictation, the editor is left alone from then on.

export function createLiveInsert(editor) {
  const canTrack = typeof editor.plainText === "string" && typeof editor.cursorOffset === "number" &&
    typeof editor.deleteCharBackward === "function";
  let before = "";
  let after = "";
  let lead = "";
  if (canTrack) {
    const all = editor.plainText;
    const at = editor.cursorOffset;
    before = all.slice(0, at);
    after = all.slice(at);
    lead = before && !/\s$/.test(before) ? " " : "";
  }
  let shown = "";
  let detached = false;

  function write(next) {
    if (detached || next === shown) return;
    if (editor.isDestroyed) { detached = true; return; }
    if (editor.plainText !== before + shown + after) { detached = true; return; }
    const end = before.length + shown.length;
    if (editor.cursorOffset !== end) editor.cursorOffset = end;
    let same = 0;
    const max = Math.min(shown.length, next.length);
    while (same < max && shown[same] === next[same]) same++;
    const remove = Array.from(shown.slice(same)).length;
    for (let i = 0; i < remove; i++) editor.deleteCharBackward();
    const add = next.slice(same);
    if (add) editor.insertText(add);
    shown = next;
    if (editor.plainText !== before + shown + after) detached = true;
  }

  return {
    live: canTrack,
    get detached() { return detached; },
    // Show the transcript so far.
    update(text) { if (canTrack) write(text ? lead + text : ""); },
    // Put the final transcript in place. Returns false if the prompt was edited by hand meanwhile.
    commit(text) {
      if (!canTrack) {
        if (text && !editor.isDestroyed) editor.insertText(text);
        return true;
      }
      write(text ? lead + text : "");
      return !detached;
    },
    // Take the dictated text back out.
    remove() { if (canTrack) write(""); },
  };
}
