# opencode-claude-voice

Voice dictation for the OpenCode V2 terminal UI. Hold the spacebar in the prompt, talk, and let go: the text appears in the prompt and is left for you to review and send.

Audio is transcribed by the speech service that Claude Code's `/voice` uses, with the claude.ai login Claude Code keeps on your machine. No API key is involved.

This is an unofficial plugin. The speech service is undocumented and can change or stop working at any time. It is not affiliated with or endorsed by Anthropic or the OpenCode project, and using a claude.ai login outside Anthropic's own applications may not be allowed by Anthropic's terms. Use it at your own risk.

## Requirements

- Windows x64, or Debian/Ubuntu x64
- OpenCode 2.0 or later (tested on 2.5.1 and 2.6.0)
- A Claude account, meaning a claude.ai login on a subscription plan (tested on Max). An Anthropic API or Console account is not needed and will not work: per Claude Code's documentation, the speech service is only available to a claude.ai login, not to an API key.
- Claude Code installed, on `PATH` as `claude`, and signed in with that Claude account

## Install

Installers are attached to each [release](https://github.com/tkirkland/opencode-claude-voice/releases).

### Windows

Run `opencode-claude-voice-<version>-windows-x64-setup.exe`. It installs for the current user without admin rights, into `%LOCALAPPDATA%\opencode-claude-voice`, and adds the plugin to `~/.config/opencode/cli.json` (a backup of that file is kept beside it). Uninstalling from Windows Settings removes both. Restart OpenCode afterwards.

### Debian and Ubuntu

```
sudo apt install ./opencode-claude-voice_<version>_amd64.deb
opencode-claude-voice enable
```

The package installs the plugin system-wide under `/usr/lib/opencode-claude-voice`. OpenCode's terminal config is per user, so each user who wants the plugin runs `opencode-claude-voice enable` once; `disable` removes it and `status` shows whether it is on. Restart OpenCode afterwards.

The recorder uses ALSA and falls back to the PulseAudio or PipeWire device when there is no ALSA default (WSL, for example), which needs `libasound2-plugins`.

### From source

Clone the repository, build the recorder, and add the folder to the `plugins` array in `~/.config/opencode/cli.json`.

```
git clone https://github.com/tkirkland/opencode-claude-voice
cd opencode-claude-voice
mkdir bin
```

Windows, with the C# compiler that ships with it:

```
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /optimize /out:bin\rec.exe src\rec.cs
```

Linux, with `gcc` and `libasound2-dev`:

```
gcc -O2 -o bin/rec src/rec-linux.c -lasound
```

```json
{
  "plugins": [
    {
      "package": "/path/to/opencode-claude-voice",
      "options": { "language": "en" }
    }
  ]
}
```

## Use

| Action | Result |
| --- | --- |
| Hold `space` in the prompt | Dictate while held; release to finish |
| `alt+v` | Start dictation; press again to finish |
| `/voice` | Turn voice on or off; `/voice on` and `/voice off` set it directly |
| `/voice-cancel` | Stop and take the dictated text back out |

Single presses of the spacebar type a space as usual. The `/voice` switch is remembered across restarts; while it is off, holding space and `alt+v` do nothing. Dictated text is never sent for you unless `autoSubmit` is on.

## Options

Set these under `options` in `cli.json`.

| Option | Default | Meaning |
| --- | --- | --- |
| `language` | `"en"` | Dictation language code |
| `holdSpace` | `true` | Hold the spacebar to dictate |
| `keybind` | `"alt+v"` | Start/finish key |
| `cancelKeybind` | none | Key that stops and removes the dictated text |
| `device` | system default | Input device: a number from `rec.exe --list` on Windows, an ALSA name from `rec --list` on Linux |
| `autoSubmit` | `false` | Send the prompt when dictation finishes |
| `claudePath` | `"claude"` | Claude Code executable |
| `recordCommand` | none | Command (array) that writes raw PCM s16le 16 kHz mono to stdout, replacing the bundled recorder |

## How it works

- The bundled recorder (`rec.exe` on Windows, `rec` on Linux) records the microphone as raw 16 kHz mono PCM and stops when the plugin closes its stdin.
- The plugin streams that audio over a WebSocket to the speech service and receives the transcript so far as it grows.
- The transcript is typed into the focused prompt editor and revised in place as the service corrects earlier words.
- The plugin only reads the login in `~/.claude/.credentials.json`. When the access token has expired it runs `claude -p "ok"` once so Claude Code renews it, which uses one small request on your plan.
- A terminal reports no key release, so a held spacebar is detected from key repeats, and release from the repeats stopping.

A log is written to `~/.local/state/opencode-claude-voice/voice.log`. It never contains the login.

## Test

With a valid login, this streams a sample recording through the service and checks the text lands in a stand-in prompt editor:

```
node test/e2e.mjs test/sample.wav
```

`node test/e2e.mjs --mic 5` does the same from the microphone for five seconds.

## Limits

- On Linux, the recorder, the package and the plugin inside OpenCode have each been tested, but a full dictation inside OpenCode on Linux has not, and the hold-space timings were measured in a Windows terminal only.
- A recording stops by itself after ten minutes.
