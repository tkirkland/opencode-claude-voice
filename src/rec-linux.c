/* rec - records the microphone and writes raw PCM (16 kHz, mono, signed
 * 16-bit little-endian) to stdout until stdin closes. Linux, ALSA.
 *   rec                 record from the default input device (ALSA "default", else the
 *                       PulseAudio or PipeWire device, for systems with no ALSA default such as WSL)
 *   rec --device NAME   record from the ALSA device NAME
 *   rec --list          list input devices
 * Build: gcc -O2 -o bin/rec src/rec-linux.c -lasound
 */
#include <alsa/asoundlib.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define RATE 16000
#define FRAMES 800 /* 50 ms */

static int list_devices(void) {
    void **hints;
    if (snd_device_name_hint(-1, "pcm", &hints) < 0) return 1;
    for (void **h = hints; *h; h++) {
        char *name = snd_device_name_get_hint(*h, "NAME");
        char *desc = snd_device_name_get_hint(*h, "DESC");
        char *ioid = snd_device_name_get_hint(*h, "IOID");
        if (name && (!ioid || strcmp(ioid, "Input") == 0)) {
            if (desc) { char *nl = strchr(desc, '\n'); if (nl) *nl = '\0'; }
            printf("%s\t%s\n", name, desc ? desc : "");
        }
        free(name); free(desc); free(ioid);
    }
    snd_device_name_free_hint(hints);
    return 0;
}

/* ALSA prints its own diagnostics to stderr; ours are enough. */
static void quiet(const char *file, int line, const char *function, int err, const char *fmt, ...) {
    (void)file; (void)line; (void)function; (void)err; (void)fmt;
}

/* True once the parent has closed our stdin (or died). */
static int stdin_closed(void) {
    struct pollfd p = { .fd = 0, .events = POLLIN };
    if (poll(&p, 1, 0) <= 0) return 0;
    if (p.revents & POLLIN) {
        char buf[64];
        ssize_t n = read(0, buf, sizeof buf);
        return n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN);
    }
    return (p.revents & (POLLHUP | POLLERR | POLLNVAL)) != 0;
}

int main(int argc, char **argv) {
    const char *device = NULL;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--list") == 0) return list_devices();
        if (strcmp(argv[i], "--device") == 0 && i + 1 < argc) device = argv[++i];
    }
    signal(SIGPIPE, SIG_IGN);

    snd_lib_error_set_handler(quiet);

    snd_pcm_t *pcm = NULL;
    int rc = -1;
    if (device) {
        rc = snd_pcm_open(&pcm, device, SND_PCM_STREAM_CAPTURE, 0);
    } else {
        static const char *const fallbacks[] = { "default", "pulse", "pipewire" };
        for (size_t i = 0; i < sizeof fallbacks / sizeof fallbacks[0] && rc < 0; i++) {
            device = fallbacks[i];
            rc = snd_pcm_open(&pcm, device, SND_PCM_STREAM_CAPTURE, 0);
        }
        if (rc < 0) device = "default";
    }
    if (rc < 0) { fprintf(stderr, "cannot open audio input '%s': %s\n", device, snd_strerror(rc)); return 3; }
    rc = snd_pcm_set_params(pcm, SND_PCM_FORMAT_S16_LE, SND_PCM_ACCESS_RW_INTERLEAVED, 1, RATE, 1, 100000);
    if (rc < 0) { fprintf(stderr, "cannot set 16 kHz mono capture: %s\n", snd_strerror(rc)); return 4; }

    short buf[FRAMES];
    for (;;) {
        if (stdin_closed()) break;
        snd_pcm_sframes_t got = snd_pcm_readi(pcm, buf, FRAMES);
        if (got < 0) {
            got = snd_pcm_recover(pcm, (int)got, 1);
            if (got < 0) { fprintf(stderr, "capture failed: %s\n", snd_strerror((int)got)); snd_pcm_close(pcm); return 5; }
            continue;
        }
        const char *p = (const char *)buf;
        size_t left = (size_t)got * sizeof(short);
        while (left > 0) {
            ssize_t w = write(1, p, left);
            if (w < 0) { if (errno == EINTR) continue; snd_pcm_close(pcm); return 0; } /* reader went away */
            p += w; left -= (size_t)w;
        }
    }
    snd_pcm_close(pcm);
    return 0;
}
