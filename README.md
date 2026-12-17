# opencode-claude-voice

Voice dictation for the OpenCode V2 terminal UI. Hold the spacebar in the prompt, talk, and let go: the text appears in the prompt and is left for you to review and send.

Audio is transcribed by the speech service that Claude Code's `/voice` uses, with the claude.ai login Claude Code keeps on your machine. No API key is involved.

This is an unofficial plugin. The speech service is undocumented and can change or stop working at any time. It is not affiliated with or endorsed by Anthropic or the OpenCode project, and using a claude.ai login outside Anthropic's own applications may not be allowed by Anthropic's terms. Use it at your own risk.

## Requirements

- Windows x64 (the bundled recorder uses the Windows audio API)
- OpenCode 2.x (tested on 2.5.1 and 2.6.0)
- Claude Code installed, on `PATH` as `claude`, and logged in with a claude.ai subscription

## Install

Clone the repository and build the recorder with the C# compiler that ships with Windows:

```
git clone https://github.com/tkirkland/opencode-claude-voice
cd opencode-claude-voice
mkdir bin
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /optimize /out:bin\rec.exe src\rec.cs
```

Add the folder to the `plugins` array in `~/.config/opencode/cli.json`, keeping whatever is already there:

```json
{
  "plugins": [
    {
      "package": "C:/path/to/opencode-claude-voice",
      "options": { "language": "en" }
    }
  ]
}
```

Restart OpenCode.

## Use

| Action | Result |
| --- | --- |
| Hold `space` in the prompt | Dictate while held; release to finish |
| `alt+v` | Start dictation; press again to finish |

Single presses of the spacebar type a space as usual. Dictated text is never sent for you unless `autoSubmit` is on.

## Options

Set these under `options` in `cli.json`.

| Option | Default | Meaning |
| --- | --- | --- |
| `language` | `"en"` | Dictation language code |
| `holdSpace` | `true` | Hold the spacebar to dictate |
| `keybind` | `"alt+v"` | Start/finish key |
| `cancelKeybind` | none | Key that stops and removes the dictated text |
| `device` | system default | Input device number from `bin\rec.exe --list` |
| `autoSubmit` | `false` | Send the prompt when dictation finishes |
| `claudePath` | `"claude"` | Claude Code executable |
| `recordCommand` | none | Command (array) that writes raw PCM s16le 16 kHz mono to stdout, replacing `bin\rec.exe` |

## How it works

- `bin\rec.exe` records the microphone as raw 16 kHz mono PCM and stops when the plugin closes its stdin.
- The plugin streams that audio over a WebSocket to the speech service and receives the transcript so far as it grows.
- The transcript is typed into the focused prompt editor and revised in place as the service corrects earlier words.
- The plugin only reads the login in `~/.claude/.credentials.json`. When the access token has expired it runs `claude -p "ok"` once so Claude Code renews it, which uses one small request on your plan.
- A terminal reports no key release, so a held spacebar is detected from key repeats, and release from the repeats stopping.

A log is written to `voice.log` in the plugin folder. It never contains the login.

## Test

With a valid login, this streams a sample recording through the service and checks the text lands in a stand-in prompt editor:

```
node test\e2e.mjs test\sample.wav
```

`node test\e2e.mjs --mic 5` does the same from the microphone for five seconds.

## Limits

- Windows only as shipped. Other systems need `recordCommand`, which is untested.
- `/voice` and `/voice-cancel` are registered but do not appear in OpenCode's slash completion.
- A recording stops by itself after ten minutes.
