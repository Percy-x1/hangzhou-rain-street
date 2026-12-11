import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, lfilter, resample_poly

SR = 48000
ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / "public" / "audio"


def load_wav_mono_48k(path: Path) -> np.ndarray:
    sr, data = wavfile.read(path)
    if data.ndim > 1:
        data = data[:, 0]
    if data.dtype == np.int16:
        x = data.astype(np.float32) / 32768.0
    elif data.dtype == np.int32:
        x = data.astype(np.float32) / 2147483648.0
    else:
        x = data.astype(np.float32)
    if sr != SR:
        g = math.gcd(SR, sr)
        x = resample_poly(x, SR // g, sr // g).astype(np.float32)
    return x


def butter_filter(x: np.ndarray, btype: str, cutoff, order=2) -> np.ndarray:
    nyq = 0.5 * SR
    wn = [c / nyq for c in cutoff] if isinstance(cutoff, (list, tuple)) else cutoff / nyq
    b, a = butter(order, wn, btype=btype)
    return lfilter(b, a, x).astype(np.float32)


def pan_stereo(mono: np.ndarray, pan_u: float) -> np.ndarray:
    pan = np.clip((pan_u * 2.0 - 1.0) * 0.72, -1.0, 1.0)
    angle = (pan + 1.0) * (math.pi / 4.0)
    return np.stack([mono * math.cos(angle), mono * math.sin(angle)], axis=-1)


def mix_at(buf: np.ndarray, stereo_clip: np.ndarray, start_sec: float, gain: float = 1.0) -> None:
    idx = int(round(start_sec * SR))
    if idx >= len(buf) or idx + len(stereo_clip) <= 0:
        return
    src_start = max(0, -idx)
    dst_start = max(0, idx)
    length = min(len(stereo_clip) - src_start, len(buf) - dst_start)
    if length > 0:
        buf[dst_start : dst_start + length] += stereo_clip[src_start : src_start + length] * gain


def build_reverb_ir(duration_sec: float, decay: float, rng: np.random.Generator) -> np.ndarray:
    n = int(SR * duration_sec)
    t = np.linspace(0.0, 1.0, n, dtype=np.float32)
    env = np.power(1.0 - t, decay)
    ir_l = butter_filter(rng.standard_normal(n).astype(np.float32) * env, "lowpass", 3600, order=2)
    ir_r = butter_filter(rng.standard_normal(n).astype(np.float32) * env, "lowpass", 3600, order=2)
    ir = np.stack([ir_l, ir_r], axis=-1)
    peak = float(np.max(np.abs(ir))) + 1e-6
    return ir * (0.28 / peak)


def midi_to_hz(midi: int) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def synth_rain_bed(
    duration: float,
    rain_curve: list[dict],
    cctv_windows: list[dict],
    rng: np.random.Generator,
) -> np.ndarray:
    n = int(math.ceil(duration * SR))
    t = np.arange(n, dtype=np.float32) / SR

    # Interpolate dynamic rain intensity curve
    pts_t = np.array([p["t"] for p in rain_curve], dtype=np.float32)
    pts_v = np.array([p["v"] for p in rain_curve], dtype=np.float32)
    rain_env = np.interp(t, pts_t, pts_v).astype(np.float32)

    # Slight CCTV filter ducking during surveillance windows
    cctv_mask = np.zeros(n, dtype=np.float32)
    for w in cctv_windows:
        s = int(w["start"] * SR)
        e = int(w["end"] * SR)
        cctv_mask[max(0, s) : min(n, e)] = 1.0

    # Stereo uncorrelated noise layers for lush immersive rain
    n_l = rng.standard_normal(n).astype(np.float32)
    n_r = rng.standard_normal(n).astype(np.float32)

    hiss_l = butter_filter(n_l, "bandpass", (850, 4600), order=2)
    hiss_r = butter_filter(n_r, "bandpass", (850, 4600), order=2)

    rumble_l = butter_filter(n_l, "lowpass", 260, order=2)
    rumble_r = butter_filter(n_r, "lowpass", 260, order=2)

    bed_gain = (0.045 + rain_env * 0.145) * (1.0 - 0.35 * cctv_mask)
    rumble_gain = (0.055 + rain_env * 0.115) * (1.0 - 0.45 * cctv_mask)

    out = np.zeros((n, 2), dtype=np.float32)
    out[:, 0] = hiss_l * bed_gain + rumble_l * rumble_gain
    out[:, 1] = hiss_r * bed_gain + rumble_r * rumble_gain

    # Stochastic puddle plinks & raindrop patters
    cur = 0.08
    while cur < duration - 0.1:
        r_val = float(np.interp(cur, pts_t, pts_v))
        if r_val > 0.08:
            if rng.random() < 0.38:
                # Water puddle plink
                d = int(0.04 * SR)
                tt = np.arange(d, dtype=np.float32) / SR
                f0 = 950.0 + float(rng.random()) * 1300.0
                phase = 2.0 * math.pi * f0 * (tt + 0.22 * tt * tt / 0.04)
                plink = np.sin(phase) * np.exp(-tt / 0.011) * np.minimum(1.0, tt / 0.002)
                amp = (0.012 + r_val * 0.016) * (0.5 + float(rng.random()) * 0.6)
                mix_at(out, pan_stereo(plink.astype(np.float32), float(rng.random())), cur, amp)
            else:
                # Crisp droplet tick on wet awning/leaves
                d = int(0.016 * SR)
                tt = np.arange(d, dtype=np.float32) / SR
                tick = butter_filter(rng.standard_normal(d).astype(np.float32), "bandpass", (2400, 6200), order=2)
                tick *= np.exp(-tt / 0.004)
                amp = (0.016 + r_val * 0.022) * (0.4 + float(rng.random()) * 0.7)
                mix_at(out, pan_stereo(tick, float(rng.random())), cur, amp)
        cur += (0.04 + float(rng.random()) * 0.11) / (0.45 + r_val * 1.25)

    return out


def synth_hangzhou_bgm(duration: float, rng: np.random.Generator) -> np.ndarray:
    """Lush rainy-night felt piano + misty warm string pad in D minor 9 / Jiangnan pentatonic."""
    n = int(math.ceil(duration * SR))
    dry = np.zeros((n, 2), dtype=np.float32)

    chords = [
        {"bass": 38, "pad": [50, 57, 60, 64], "mel": [69, 72, 74, 76, 81]},
        {"bass": 46, "pad": [53, 57, 62, 65], "mel": [69, 70, 74, 77, 81]},
        {"bass": 43, "pad": [50, 55, 58, 62], "mel": [67, 69, 74, 77, 79]},
        {"bass": 45, "pad": [52, 57, 62, 64], "mel": [69, 72, 74, 76, 79]},
        {"bass": 41, "pad": [53, 57, 60, 64], "mel": [72, 74, 76, 79, 81]},
        {"bass": 40, "pad": [52, 55, 60, 62], "mel": [67, 72, 74, 76, 79]},
        {"bass": 38, "pad": [50, 53, 57, 64], "mel": [69, 72, 74, 76, 81]},
        {"bass": 45, "pad": [52, 55, 60, 64], "mel": [67, 69, 72, 76, 79]},
    ]

    def add_felt_note(midi: int, start: float, vel: float, dur: float, pan_u: float) -> None:
        freq = midi_to_hz(midi)
        ln = int(dur * SR)
        tt = np.arange(ln, dtype=np.float32) / SR
        sig = np.sin(2 * math.pi * freq * tt) + 0.16 * np.sin(2 * math.pi * freq * 2.0 * tt) * np.exp(-tt * 2.4)
        sig += 0.045 * np.sin(2 * math.pi * freq * 3.0 * tt) * np.exp(-tt * 4.5)
        env = np.minimum(1.0, tt / 0.018) * np.exp(-tt / (dur * 0.38))
        note = butter_filter((sig * env).astype(np.float32), "lowpass", min(3000.0, freq * 4.2), order=2)
        mix_at(dry, pan_stereo(note, pan_u), start, vel)

    def add_pad_bar(midis: list[int], start: float, bar_dur: float) -> None:
        ln = int(bar_dur * 1.18 * SR)
        tt = np.arange(ln, dtype=np.float32) / SR
        env = np.sin(np.clip(tt / (bar_dur * 1.18), 0.0, 1.0) * math.pi) ** 1.35
        for idx, m in enumerate(midis):
            f = midi_to_hz(m)
            # Warm detuned stereo strings/pad
            v1 = np.sin(2 * math.pi * (f * 0.997) * tt) + 0.25 * np.sin(2 * math.pi * (f * 1.994) * tt)
            v2 = np.sin(2 * math.pi * (f * 1.003) * tt) + 0.20 * np.sin(2 * math.pi * (f * 2.006) * tt)
            sig = butter_filter(((v1 + v2) * 0.5 * env).astype(np.float32), "lowpass", 620.0, order=2)
            pan_u = 0.25 + 0.5 * (idx / max(1, len(midis) - 1))
            mix_at(dry, pan_stereo(sig, pan_u), start, 0.052)

    step_sec = 0.468
    total_steps = int(duration / step_sec) + 1
    for step in range(total_steps):
        t0 = step * step_sec
        if t0 > duration - 1.2:
            break
        bar_idx = (step // 8) % len(chords)
        beat = step % 8
        c = chords[bar_idx]

        if beat == 0:
            add_pad_bar(c["pad"], t0, step_sec * 8)
            add_felt_note(c["bass"], t0, 0.20, 3.3, 0.42)
            add_felt_note(c["pad"][0] + 12, t0 + 0.05, 0.13, 2.5, 0.36)
        elif beat == 2:
            add_felt_note(c["pad"][2] + 12, t0, 0.11, 2.2, 0.58)
        elif beat == 3:
            add_felt_note(c["mel"][(bar_idx * 2 + 1) % len(c["mel"])], t0 + 0.01, 0.105, 2.5, 0.66)
        elif beat == 4:
            add_felt_note(c["pad"][1] + 12, t0, 0.10, 2.3, 0.45)
            add_felt_note(c["pad"][3] + 12, t0 + 0.08, 0.085, 2.1, 0.62)
        elif beat == 6:
            add_felt_note(c["mel"][(bar_idx + 2) % len(c["mel"])], t0, 0.12, 2.7, 0.68)
        elif beat == 7 and (bar_idx % 2 == 1):
            add_felt_note(c["mel"][0], t0 + 0.02, 0.08, 2.0, 0.38)

    # Apply lush 2.4s concert/rainy-night stereo reverb
    ir = build_reverb_ir(2.4, 2.4, rng)
    wet_l = fftconvolve(dry[:, 0], ir[:, 0], mode="full")[:n]
    wet_r = fftconvolve(dry[:, 1], ir[:, 1], mode="full")[:n]
    out = dry * 0.62 + np.stack([wet_l, wet_r], axis=-1) * 0.55

    # Smooth 1.2s fade-in and 2.0s fade-out
    fi = min(n, int(1.2 * SR))
    fo = min(n, int(2.0 * SR))
    out[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)[:, None]
    out[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)[:, None]
    return out * 0.58


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: render_audio_mix.py <timeline.json> <output.wav>")
        sys.exit(1)

    timeline_path = Path(sys.argv[1])
    out_wav_path = Path(sys.argv[2])
    tl = json.loads(timeline_path.read_text(encoding="utf-8"))

    duration = float(tl["duration"])
    events = tl.get("events", [])
    rain_curve = tl.get("rainCurve", [{"t": 0.0, "v": 0.32}, {"t": duration, "v": 0.32}])
    cctv_windows = tl.get("cctvWindows", [])

    rng = np.random.default_rng(20261211)
    n = int(math.ceil(duration * SR))

    # Load real CC0 recorded switch WAVs
    sw_on = load_wav_mono_48k(AUDIO_DIR / "switch_on.wav")
    sw_off = load_wav_mono_48k(AUDIO_DIR / "switch_off.wav")
    brk_on = load_wav_mono_48k(AUDIO_DIR / "breaker_on.wav")
    brk_off = load_wav_mono_48k(AUDIO_DIR / "breaker_off.wav")

    # 1. Background rain ambience + Hangzhou rainy-night BGM
    mix = synth_rain_bed(duration, rain_curve, cctv_windows, rng)
    mix += synth_hangzhou_bgm(duration, rng)

    # 2. Mix frame-exact real CC0 switch clicks & fixture ignitions
    sfx_bus = np.zeros((n, 2), dtype=np.float32)

    for ev in events:
        t0 = float(ev["time"])
        kind = ev["kind"]
        pan_u = float(ev.get("panU", 0.5))

        if kind == "lamp":
            ltype = ev.get("lampType", "incandescent")
            turning_on = bool(ev.get("turningOn", True))
            is_far = bool(ev.get("isFar", False))
            is_heavy = ltype in ("sodium", "led")

            sample = (brk_on if turning_on else brk_off) if is_heavy else (sw_on if turning_on else sw_off)
            if is_far:
                sample = butter_filter(sample, "lowpass", 4800.0, order=2)

            gain = 0.58 if is_far else 0.88
            mix_at(sfx_bus, pan_stereo(sample, pan_u), t0, gain)

            if turning_on and ltype == "fluorescent":
                # Subtle dry flicker static micro-ticks + warm 100Hz ballast hum
                for delay, amp in [(0.04, 0.16), (0.165, 0.14), (0.305, 0.15), (0.405, 0.22)]:
                    d = int(0.009 * SR)
                    tt = np.arange(d, dtype=np.float32) / SR
                    spark = butter_filter(rng.standard_normal(d).astype(np.float32), "bandpass", (2400, 6000), order=2)
                    spark *= np.exp(-tt / 0.0025)
                    mix_at(sfx_bus, pan_stereo(spark, pan_u), t0 + delay, amp)

                hd = int(0.65 * SR)
                ht = np.arange(hd, dtype=np.float32) / SR
                hum = np.sin(2 * math.pi * 100.0 * ht) + 0.35 * np.sin(2 * math.pi * 200.0 * ht)
                hum *= np.minimum(1.0, ht / 0.08) * np.exp(-ht / 0.35)
                mix_at(sfx_bus, pan_stereo(hum.astype(np.float32), pan_u), t0 + 0.04, 0.045)

            elif turning_on and ltype == "sodium":
                hd = int(1.9 * SR)
                ht = np.arange(hd, dtype=np.float32) / SR
                hum = np.sin(2 * math.pi * 100.0 * ht) + 0.4 * np.sin(2 * math.pi * 200.0 * ht)
                hum *= np.minimum(1.0, ht / 0.25) * np.exp(-ht / 1.1)
                mix_at(sfx_bus, pan_stereo(hum.astype(np.float32), pan_u), t0 + 0.03, 0.05)

        elif kind == "orb":
            mix_at(sfx_bus, pan_stereo(sw_on, pan_u), t0, 0.65)

        elif kind == "camera":
            to_cctv = bool(ev.get("toCctv", False))
            mix_at(sfx_bus, pan_stereo(sw_on if to_cctv else sw_off, 0.5), t0, 0.65)
            if to_cctv:
                bd = int(0.095 * SR)
                bt = np.arange(bd, dtype=np.float32) / SR
                beep = np.sin(2 * math.pi * 1480.0 * bt) * np.exp(-bt / 0.045)
                mix_at(sfx_bus, pan_stereo(beep.astype(np.float32), 0.5), t0 + 0.025, 0.075)

    # Subtle 10% wet alley air on switch SFX so they sit naturally in the rainy street
    alley_ir = build_reverb_ir(0.45, 3.8, rng)
    sfx_wet_l = fftconvolve(sfx_bus[:, 0], alley_ir[:, 0], mode="full")[:n]
    sfx_wet_r = fftconvolve(sfx_bus[:, 1], alley_ir[:, 1], mode="full")[:n]
    mix += sfx_bus + np.stack([sfx_wet_l, sfx_wet_r], axis=-1) * 0.14

    # Smooth overall fade-out at very end (last 0.4s)
    tail = min(n, int(0.4 * SR))
    mix[-tail:] *= np.linspace(1.0, 0.0, tail, dtype=np.float32)[:, None]

    # Gentle soft limiter & normalize cleanly to -1 dBFS (0.89)
    mix = np.tanh(mix * 1.15) * 0.92
    peak = float(np.max(np.abs(mix))) + 1e-6
    if peak > 0.89:
        mix *= 0.89 / peak

    out_wav_path.parent.mkdir(parents=True, exist_ok=True)
    wavfile.write(out_wav_path, SR, np.clip(mix * 32767.0, -32768, 32767).astype(np.int16))
    print(f"Rendered frame-synced stereo audio ({duration:.1f}s @ 48kHz, {len(events)} SFX events) -> {out_wav_path}")


if __name__ == "__main__":
    main()
