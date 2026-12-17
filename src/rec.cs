// rec.exe - records the microphone and writes raw PCM (16 kHz, mono, signed
// 16-bit little-endian) to stdout until stdin closes. No dependencies: winmm.
//   rec.exe            record from the default input device
//   rec.exe --device N record from device N
//   rec.exe --list     list input devices
// Build: csc /nologo /optimize /out:..\bin\rec.exe rec.cs
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

class Rec
{
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct WAVEFORMATEX
    {
        public ushort wFormatTag; public ushort nChannels; public uint nSamplesPerSec;
        public uint nAvgBytesPerSec; public ushort nBlockAlign; public ushort wBitsPerSample; public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEHDR
    {
        public IntPtr lpData; public uint dwBufferLength; public uint dwBytesRecorded; public IntPtr dwUser;
        public uint dwFlags; public uint dwLoops; public IntPtr lpNext; public IntPtr reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 1)]
    struct WAVEINCAPS
    {
        public ushort wMid; public ushort wPid; public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szPname;
        public uint dwFormats; public ushort wChannels; public ushort wReserved1;
    }

    [DllImport("winmm.dll")] static extern uint waveInGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int waveInGetDevCapsW(UIntPtr id, out WAVEINCAPS caps, int size);
    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint id, ref WAVEFORMATEX fmt, IntPtr cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);

    const uint WAVE_MAPPER = 0xFFFFFFFF;
    const uint WHDR_DONE = 1;
    const int BUFFERS = 8;
    const int BUFFER_BYTES = 1600; // 50 ms at 16 kHz mono 16-bit
    static volatile bool stop;

    static int Main(string[] args)
    {
        uint device = WAVE_MAPPER;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--list")
            {
                uint n = waveInGetNumDevs();
                for (uint d = 0; d < n; d++)
                {
                    WAVEINCAPS caps;
                    if (waveInGetDevCapsW((UIntPtr)d, out caps, Marshal.SizeOf(typeof(WAVEINCAPS))) == 0)
                        Console.Out.WriteLine(d + "\t" + caps.szPname);
                }
                return 0;
            }
            if (args[i] == "--device" && i + 1 < args.Length) device = uint.Parse(args[++i]);
        }

        if (waveInGetNumDevs() == 0) { Console.Error.WriteLine("no audio input device"); return 2; }

        WAVEFORMATEX fmt = new WAVEFORMATEX();
        fmt.wFormatTag = 1; fmt.nChannels = 1; fmt.nSamplesPerSec = 16000; fmt.wBitsPerSample = 16;
        fmt.nBlockAlign = 2; fmt.nAvgBytesPerSec = 32000; fmt.cbSize = 0;

        IntPtr h;
        int rc = waveInOpen(out h, device, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
        if (rc != 0) { Console.Error.WriteLine("waveInOpen failed: " + rc); return 3; }

        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
        IntPtr[] hdrs = new IntPtr[BUFFERS];
        IntPtr[] data = new IntPtr[BUFFERS];
        for (int i = 0; i < BUFFERS; i++)
        {
            data[i] = Marshal.AllocHGlobal(BUFFER_BYTES);
            hdrs[i] = Marshal.AllocHGlobal(hdrSize);
            WAVEHDR hd = new WAVEHDR();
            hd.lpData = data[i]; hd.dwBufferLength = BUFFER_BYTES;
            Marshal.StructureToPtr(hd, hdrs[i], false);
            waveInPrepareHeader(h, hdrs[i], hdrSize);
            waveInAddBuffer(h, hdrs[i], hdrSize);
        }

        // Stop when the parent closes our stdin (or dies).
        Thread watcher = new Thread(delegate ()
        {
            try { Stream sin = Console.OpenStandardInput(); byte[] b = new byte[16]; while (sin.Read(b, 0, b.Length) > 0) { } }
            catch { }
            stop = true;
        });
        watcher.IsBackground = true;
        watcher.Start();

        rc = waveInStart(h);
        if (rc != 0) { Console.Error.WriteLine("waveInStart failed: " + rc); return 4; }

        Stream sout = Console.OpenStandardOutput();
        byte[] managed = new byte[BUFFER_BYTES];
        int next = 0;
        try
        {
            while (!stop)
            {
                WAVEHDR hd = (WAVEHDR)Marshal.PtrToStructure(hdrs[next], typeof(WAVEHDR));
                if ((hd.dwFlags & WHDR_DONE) == 0) { Thread.Sleep(5); continue; }
                int got = (int)hd.dwBytesRecorded;
                if (got > 0)
                {
                    Marshal.Copy(hd.lpData, managed, 0, got);
                    sout.Write(managed, 0, got);
                    sout.Flush();
                }
                // Clear the done flag and hand the buffer back.
                hd.dwFlags &= ~WHDR_DONE; hd.dwBytesRecorded = 0;
                Marshal.StructureToPtr(hd, hdrs[next], false);
                waveInAddBuffer(h, hdrs[next], hdrSize);
                next = (next + 1) % BUFFERS;
            }
        }
        catch (IOException) { }

        waveInReset(h);
        for (int i = 0; i < BUFFERS; i++) waveInUnprepareHeader(h, hdrs[i], hdrSize);
        waveInClose(h);
        return 0;
    }
}
