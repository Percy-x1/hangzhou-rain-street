import type { CameraMode, LampType } from './types';

/**
 * Cinema-grade procedural Web Audio engine for the Hangzhou rainy street:
 * 1. Master DynamicsCompressor + stereo wet-alley ConvolverNode reverb (realistic outdoor acoustics)
 * 2. Loud, tactile, realistic physical switch SFX:
 *    - Bakelite rocker / pull-cord switch double-snap ("ka-DA!") for incandescent lights
 *    - Heavy metallic breaker / contactor clunk + rising igniter hum for high-pressure sodium lamp
 *    - Crisp switch + metallic bimetallic starter ticks & electrical arc crackles synced to fluorescent/sign flicker
 *    - Distance-filtered reverberant relay click for the far alley LED streetlamp
 * 3. Generative Hangzhou Rainy-Night Background Music (Felt Piano / Warm Rhodes + Lush Night Pad + Soft Bass)
 * 4. Dynamic rain ambience (street rumble + rainfall bed + puddle plinks + metal awning patters)
 */
export class StreetAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private alleyReverb: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private switchBuffers: Record<string, AudioBuffer> = {};
  private customSwitchOn: AudioBuffer | null = null;
  private customSwitchOff: AudioBuffer | null = null;
  private customBreakerOn: AudioBuffer | null = null;
  private customBreakerOff: AudioBuffer | null = null;
  private customAudioLoaded = false;
  private rawAudioBytes = new Map<string, ArrayBuffer>();

  constructor() {
    // Pre-fetch the real CC0 WAV switch recordings immediately so click #1 has zero network latency!
    this.prefetchStaticAudio();
  }

  private prefetchStaticAudio(): void {
    const baseUrl = import.meta.env.BASE_URL;
    const files = ['switch_on.wav', 'switch_off.wav', 'breaker_on.wav', 'breaker_off.wav'];
    for (const name of files) {
      fetch(`${baseUrl}audio/${name}`)
        .then((res) => {
          const ct = res.headers.get('content-type') || '';
          if (!res.ok || ct.includes('text/html')) return null;
          return res.arrayBuffer();
        })
        .then((buf) => {
          if (buf && buf.byteLength > 256) {
            this.rawAudioBytes.set(name, buf);
            if (this.ctx && !this.customSwitchOn) {
              this.customAudioLoaded = false;
              void this.loadCustomSwitchAudio(this.ctx);
            }
          }
        })
        .catch(() => {
          // optional asset
        });
    }
  }

  // Continuous rain bed
  private rainBedGain: GainNode | null = null;
  private rainHighFilter: BiquadFilterNode | null = null;
  private rainRumbleGain: GainNode | null = null;
  private rainLevel = 0.32;
  private patterTimer: number | null = null;

  // Subtle electrical mains hum
  private humGain: GainNode | null = null;

  // 3D Orb spatial hum
  private orbOsc: OscillatorNode | null = null;
  private orbOsc2: OscillatorNode | null = null;
  private orbGain: GainNode | null = null;
  private orbFilter: BiquadFilterNode | null = null;
  private orbPanner: StereoPannerNode | null = null;

  // CCTV analog hiss
  private cctvGain: GainNode | null = null;

  // Background Music (Hangzhou rainy-night felt piano + warm pad)
  private bgmBus: GainNode | null = null;
  private bgmReverb: ConvolverNode | null = null;
  private bgmTimer: number | null = null;
  private bgmStep = 0;
  public bgmEnabled = true;
  public bgmVolume = 0.55;

  public muted = false;
  public unlocked = false;

  /** Unlock and start ambience + BGM on first user gesture */
  public unlock(): void {
    if (this.unlocked && this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.unlocked = true;

    // Master dynamics compressor keeps loud crisp switches punchy without clipping
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 14;
    comp.ratio.value = 4;
    comp.attack.value = 0.002;
    comp.release.value = 0.14;
    this.compressor = comp;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.95;
    comp.connect(master);
    master.connect(ctx.destination);
    this.masterGain = master;

    // Shared 4-second white noise buffer
    const sr = ctx.sampleRate;
    const len = sr * 4;
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    this.noiseBuffer = buf;

    // Pre-bake authentic zero-ringing mechanical switch Foley buffers (broadband plastic/breaker clacks, ZERO sine pings!)
    this.switchBuffers = {
      rocker_on: this.buildRealSwitchBuffer(ctx, {
        gapMs: 8.5,
        preCenterHz: 2300,
        mainCenterHz: 2600,
        mainQ: 0.75,
        knockHz: 540,
        knockAmp: 0.42,
        crackMs: 1.8,
        bounceMs: 2.1,
        bounceAmp: 0.24,
      }),
      rocker_off: this.buildRealSwitchBuffer(ctx, {
        gapMs: 10.0,
        preCenterHz: 1900,
        mainCenterHz: 1850,
        mainQ: 0.78,
        knockHz: 390,
        knockAmp: 0.48,
        crackMs: 2.1,
        bounceMs: 2.4,
        bounceAmp: 0.18,
      }),
      breaker_on: this.buildRealSwitchBuffer(ctx, {
        gapMs: 13.5,
        preCenterHz: 1750,
        mainCenterHz: 2150,
        mainQ: 0.7,
        knockHz: 290,
        knockAmp: 0.58,
        crackMs: 2.6,
        bounceMs: 2.9,
        bounceAmp: 0.3,
      }),
      breaker_off: this.buildRealSwitchBuffer(ctx, {
        gapMs: 12.0,
        preCenterHz: 1500,
        mainCenterHz: 1550,
        mainQ: 0.72,
        knockHz: 235,
        knockAmp: 0.6,
        crackMs: 2.8,
        bounceMs: 2.6,
        bounceAmp: 0.22,
      }),
    };

    // Stereo narrow wet-alley impulse response (crisp early wall slapback + light damp tail)
    this.alleyReverb = this.createImpulseReverb(ctx, 0.48, 3.6, [
      { ms: 13, gain: 0.36, pan: -0.6 },
      { ms: 24, gain: 0.26, pan: 0.55 },
      { ms: 42, gain: 0.16, pan: -0.3 },
    ]);
    const revSend = ctx.createGain();
    revSend.gain.value = 0.22;
    revSend.connect(this.alleyReverb);
    this.alleyReverb.connect(comp);
    this.reverbSend = revSend;

    this.setupRainAmbience(ctx, comp, buf);
    this.setupMainsHum(ctx, comp);
    this.setupOrbHum(ctx, comp);
    this.setupCctvHiss(ctx, comp, buf);
    this.setupBackgroundMusic(ctx, comp);
    void this.loadCustomSwitchAudio(ctx);

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
  }

  /**
   * Automatically load user-provided real recorded switch audio from /audio/:
   * - Supports separate /audio/switch_on.{mp3,wav} + /audio/switch_off.{mp3,wav}
   * - Or a single combined ON+OFF recording /audio/switch.{mp3,wav} (like Epidemic Sound's
   *   1-second "Light Switch, On, Off" track) and auto-slices the two click transients cleanly!
   */
  private async loadCustomSwitchAudio(ctx: AudioContext): Promise<void> {
    if (this.customAudioLoaded) return;
    this.customAudioLoaded = true;

    const baseUrl = import.meta.env.BASE_URL;
    const tryDecode = async (names: string[]): Promise<AudioBuffer | null> => {
      for (const name of names) {
        try {
          let raw = this.rawAudioBytes.get(name);
          if (!raw) {
            const res = await fetch(`${baseUrl}audio/${name}`);
            if (!res.ok) continue;
            const ct = res.headers.get('content-type') || '';
            if (ct.includes('text/html')) continue;
            raw = await res.arrayBuffer();
          }
          // Copy buffer since decodeAudioData detaches its input ArrayBuffer
          return await ctx.decodeAudioData(raw.slice(0));
        } catch {
          // ignore missing optional custom file
        }
      }
      return null;
    };

    const [onBuf, offBuf, brkOnBuf, brkOffBuf] = await Promise.all([
      tryDecode(['switch_on.wav', 'switch_on.mp3', 'switch_on.ogg']),
      tryDecode(['switch_off.wav', 'switch_off.mp3', 'switch_off.ogg']),
      tryDecode(['breaker_on.wav', 'breaker_on.mp3', 'breaker_on.ogg']),
      tryDecode(['breaker_off.wav', 'breaker_off.mp3', 'breaker_off.ogg']),
    ]);

    if (onBuf) {
      this.customSwitchOn = onBuf;
      this.customSwitchOff = offBuf || onBuf;
    }
    if (brkOnBuf) {
      this.customBreakerOn = brkOnBuf;
      this.customBreakerOff = brkOffBuf || brkOnBuf;
    }

    if (!this.customSwitchOn) {
      const combined = await tryDecode(['switch.wav', 'switch.mp3', 'switch.ogg']);
      if (combined) {
        const [first, second] = this.autoSliceOnOffPair(ctx, combined);
        this.customSwitchOn = first;
        this.customSwitchOff = second;
      }
    }
  }

  private trimLeadingSilence(ctx: AudioContext, buf: AudioBuffer): AudioBuffer {
    const ch = buf.getChannelData(0);
    const sr = buf.sampleRate;
    let peak = 0;
    for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    const thresh = peak * 0.08;
    let start = 0;
    for (let i = 0; i < ch.length; i++) {
      if (Math.abs(ch[i]) >= thresh) {
        start = Math.max(0, i - Math.floor(sr * 0.002));
        break;
      }
    }
    const len = Math.max(1, ch.length - start);
    const out = ctx.createBuffer(buf.numberOfChannels, len, sr);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      out.getChannelData(c).set(buf.getChannelData(c).subarray(start, start + len));
    }
    return out;
  }

  /** Split a combined "ON ... OFF" switch recording at the quiet midpoint between its two transient peaks */
  private autoSliceOnOffPair(ctx: AudioContext, buf: AudioBuffer): [AudioBuffer, AudioBuffer] {
    const ch = buf.getChannelData(0);
    const sr = buf.sampleRate;
    const mid = Math.floor(ch.length * 0.5);

    // Find peak in first half (ON) and second half (OFF)
    let peak1 = 0;
    let peak2 = 0;
    for (let i = 0; i < mid; i++) peak1 = Math.max(peak1, Math.abs(ch[i]));
    for (let i = mid; i < ch.length; i++) peak2 = Math.max(peak2, Math.abs(ch[i]));

    // If only one click exists in the whole file, reuse it cleanly for both
    if (peak2 < peak1 * 0.15) {
      const single = this.trimLeadingSilence(ctx, buf);
      return [single, single];
    }

    const extractHalf = (from: number, to: number, peak: number): AudioBuffer => {
      const thresh = peak * 0.07;
      let start = from;
      for (let i = from; i < to; i++) {
        if (Math.abs(ch[i]) >= thresh) {
          start = Math.max(from, i - Math.floor(sr * 0.002));
          break;
        }
      }
      // Keep up to 280ms per switch click with a clean 12ms fade-out
      const maxLen = Math.min(to - start, Math.floor(sr * 0.28));
      const out = ctx.createBuffer(buf.numberOfChannels, Math.max(1, maxLen), sr);
      const fadeSamples = Math.min(maxLen, Math.floor(sr * 0.012));
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const src = buf.getChannelData(c);
        const dst = out.getChannelData(c);
        for (let i = 0; i < maxLen; i++) {
          let v = src[start + i];
          if (i >= maxLen - fadeSamples) {
            v *= (maxLen - i) / fadeSamples;
          }
          dst[i] = v;
        }
      }
      return out;
    };

    return [extractHalf(0, mid, peak1), extractHalf(mid, ch.length, peak2)];
  }

  /**
   * Real physical mechanical wall-switch & breaker Foley synthesizer (ZERO ringing/glassy sine tails!).
   * Uses a true 2-event mechanical spring snap:
   *   1) Pre-detent dry plastic release ("t-") at t = 0ms
   *   2) Silent spring-travel gap (8.5–13.5ms)
   *   3) Main stop impact ("-CLACK!"): wide low-Q filtered broadband impact noise (1.8–2.8ms)
   *      + critically-damped 1-cycle solid plastic housing knock + tiny contact micro-bounce.
   */
  private buildRealSwitchBuffer(
    ctx: AudioContext,
    opts: {
      gapMs: number;
      preCenterHz: number;
      mainCenterHz: number;
      mainQ: number;
      knockHz: number;
      knockAmp: number;
      crackMs: number;
      bounceMs: number;
      bounceAmp: number;
    }
  ): AudioBuffer {
    const sr = ctx.sampleRate;
    const totalSamples = Math.floor(sr * 0.045);
    const raw = new Float32Array(totalSamples);

    // Helper: write a short broadband impact burst filtered through a low-Q biquad bandpass (zero ringing!)
    const addDryImpact = (startSec: number, decaySec: number, centerHz: number, q: number, gain: number) => {
      const startIdx = Math.floor(startSec * sr);
      const len = Math.min(totalSamples - startIdx, Math.floor(decaySec * 8 * sr));
      if (len <= 4) return;

      // Standard RBJ biquad bandpass coefficients (constant skirt / low Q => dry broadband crack)
      const w0 = (2 * Math.PI * centerHz) / sr;
      const alpha = Math.sin(w0) / (2 * q);
      const b0 = alpha;
      const b1 = 0;
      const b2 = -alpha;
      const a0 = 1 + alpha;
      const a1 = -2 * Math.cos(w0);
      const a2 = 1 - alpha;

      let x1 = 0,
        x2 = 0,
        y1 = 0,
        y2 = 0;

      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t / decaySec);
        // White noise excited with crisp initial impact impulse
        const x0 = ((Math.random() * 2 - 1) + (i === 0 ? 1.4 : i === 1 ? -0.9 : 0)) * env;
        const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
        raw[startIdx + i] += y0 * gain;
      }
    };

    // Helper: 1-cycle critically damped solid plastic housing knock (mathematically non-tonal!)
    const addPlasticKnock = (startSec: number, freqHz: number, gain: number) => {
      const startIdx = Math.floor(startSec * sr);
      const len = Math.min(totalSamples - startIdx, Math.floor((2.4 / freqHz) * sr));
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        // Dies to <5% within 1 single cycle -> pure solid physical plastic "clack", zero pitch!
        const env = Math.exp(-t * freqHz * 3.1);
        raw[startIdx + i] += Math.sin(2 * Math.PI * freqHz * t) * env * gain;
      }
    };

    const gapSec = opts.gapMs / 1000;
    const crackSec = opts.crackMs / 1000;

    // 1. Pre-detent dry plastic finger release ("t-") at t = 0
    addDryImpact(0, 0.0012, opts.preCenterHz, 0.85, 0.42);
    addPlasticKnock(0, opts.knockHz * 1.35, 0.16);

    // 2. Main rocker/breaker stop slap ("-CLACK!") after spring travel gap
    // Broadband mid-high plastic crack + upper air snap + solid non-tonal plastic housing knock
    addDryImpact(gapSec, crackSec, opts.mainCenterHz, opts.mainQ, 1.0);
    addDryImpact(gapSec, crackSec * 0.55, opts.mainCenterHz * 2.1, 0.65, 0.55);
    addPlasticKnock(gapSec, opts.knockHz, opts.knockAmp);

    // 3. Tiny mechanical contact settle bounce (~2ms later)
    const bounceSec = gapSec + opts.bounceMs / 1000;
    addDryImpact(bounceSec, crackSec * 0.5, opts.mainCenterHz * 1.4, 0.9, opts.bounceAmp);

    // Normalize cleanly to 0.96 peak
    let peak = 0;
    for (let i = 0; i < totalSamples; i++) {
      const a = Math.abs(raw[i]);
      if (a > peak) peak = a;
    }
    const buf = ctx.createBuffer(1, totalSamples, sr);
    const out = buf.getChannelData(0);
    const scale = peak > 0.0001 ? 0.96 / peak : 1.0;
    for (let i = 0; i < totalSamples; i++) {
      out[i] = raw[i] * scale;
    }
    return buf;
  }

  private createImpulseReverb(
    ctx: AudioContext,
    durationSec: number,
    decay: number,
    earlyTaps: Array<{ ms: number; gain: number; pan: number }>
  ): ConvolverNode {
    const sr = ctx.sampleRate;
    const length = Math.floor(sr * durationSec);
    const ir = ctx.createBuffer(2, length, sr);
    const left = ir.getChannelData(0);
    const right = ir.getChannelData(1);

    // Diffuse exponentially decaying damp tail (low-passed via simple 1-pole filter)
    let lpL = 0;
    let lpR = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      const nL = (Math.random() * 2 - 1) * env;
      const nR = (Math.random() * 2 - 1) * env;
      lpL = lpL * 0.62 + nL * 0.38;
      lpR = lpR * 0.62 + nR * 0.38;
      left[i] = lpL * 0.45;
      right[i] = lpR * 0.45;
    }

    // Crisp early reflections off the wet alley walls
    for (const tap of earlyTaps) {
      const idx = Math.floor((tap.ms / 1000) * sr);
      if (idx >= 0 && idx < length - 4) {
        const gL = tap.gain * (0.5 - tap.pan * 0.45);
        const gR = tap.gain * (0.5 + tap.pan * 0.45);
        left[idx] += gL;
        right[idx] += gR;
        left[idx + 2] += gL * 0.4;
        right[idx + 2] += gR * 0.4;
      }
    }

    const conv = ctx.createConvolver();
    conv.buffer = ir;
    return conv;
  }

  private setupRainAmbience(ctx: AudioContext, dest: AudioNode, buf: AudioBuffer): void {
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = buf;
    rainSrc.loop = true;

    const rainBP = ctx.createBiquadFilter();
    rainBP.type = 'bandpass';
    rainBP.frequency.value = 1850;
    rainBP.Q.value = 0.55;

    const rainLP = ctx.createBiquadFilter();
    rainLP.type = 'lowpass';
    rainLP.frequency.value = 4200;
    this.rainHighFilter = rainLP;

    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.0;
    this.rainBedGain = rainGain;

    rainSrc.connect(rainBP);
    rainBP.connect(rainLP);
    rainLP.connect(rainGain);
    rainGain.connect(dest);
    rainSrc.start();

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = buf;
    rumbleSrc.loop = true;

    const rumbleLP = ctx.createBiquadFilter();
    rumbleLP.type = 'lowpass';
    rumbleLP.frequency.value = 260;

    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0.0;
    this.rainRumbleGain = rumbleGain;

    rumbleSrc.connect(rumbleLP);
    rumbleLP.connect(rumbleGain);
    rumbleGain.connect(dest);
    rumbleSrc.start();

    const schedulePatter = () => {
      if (this.ctx && this.compressor && !this.muted && this.rainLevel > 0.05) {
        this.triggerRaindropPatter(this.rainLevel);
      }
      const rate = Math.max(0.15, this.rainLevel);
      const nextMs = (45 + Math.random() * 140) / (0.4 + rate * 1.4);
      this.patterTimer = window.setTimeout(schedulePatter, nextMs);
    };
    this.patterTimer = window.setTimeout(schedulePatter, 120);
  }

  private triggerRaindropPatter(intensity: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.compressor || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const isPuddlePlink = Math.random() < 0.35;

    if (isPuddlePlink) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      const baseFreq = 900 + Math.random() * 1400;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.45, now + 0.028);

      const amp = Math.min(0.02, 0.004 + intensity * 0.01) * (0.5 + Math.random() * 0.6);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

      panner.pan.value = (Math.random() * 2 - 1) * 0.75;
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.compressor);
      osc.start(now);
      osc.stop(now + 0.045);
    } else {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 2600 + Math.random() * 3400;
      filt.Q.value = 4.5;

      const gain = ctx.createGain();
      const amp = Math.min(0.028, 0.005 + intensity * 0.014) * (0.4 + Math.random() * 0.7);
      gain.gain.setValueAtTime(amp, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.016);

      const panner = ctx.createStereoPanner();
      panner.pan.value = (Math.random() * 2 - 1) * 0.85;

      src.connect(filt);
      filt.connect(gain);
      gain.connect(panner);
      panner.connect(this.compressor);
      src.start(now, Math.random() * 3.0, 0.025);
    }
  }

  private setupMainsHum(ctx: AudioContext, dest: AudioNode): void {
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 100;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 200;

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 240;

    const g = ctx.createGain();
    g.gain.value = 0;
    this.humGain = g;

    osc1.connect(filt);
    osc2.connect(filt);
    filt.connect(g);
    g.connect(dest);
    osc1.start();
    osc2.start();
  }

  private setupOrbHum(ctx: AudioContext, dest: AudioNode): void {
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 148;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 296.5;

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 420;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    const panner = ctx.createStereoPanner();
    panner.pan.value = 0;

    osc1.connect(filt);
    osc2.connect(filt);
    filt.connect(gain);
    gain.connect(panner);
    panner.connect(dest);

    osc1.start();
    osc2.start();

    this.orbOsc = osc1;
    this.orbOsc2 = osc2;
    this.orbFilter = filt;
    this.orbGain = gain;
    this.orbPanner = panner;
  }

  private setupCctvHiss(ctx: AudioContext, dest: AudioNode, buf: AudioBuffer): void {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3200;
    bp.Q.value = 1.2;

    const g = ctx.createGain();
    g.gain.value = 0;
    this.cctvGain = g;

    src.connect(bp);
    bp.connect(g);
    g.connect(dest);
    src.start();
  }

  // =========================================================================
  // GENERATIVE HANGZHOU RAINY-NIGHT BACKGROUND MUSIC
  // Warm felt piano / Rhodes + misty string pad + soft bass in D minor / Jiangnan pentatonic
  // =========================================================================
  private setupBackgroundMusic(ctx: AudioContext, dest: AudioNode): void {
    const bgmBus = ctx.createGain();
    bgmBus.gain.setValueAtTime(0.0001, ctx.currentTime);
    const targetVol = this.bgmEnabled ? this.bgmVolume * 0.52 : 0.0001;
    bgmBus.gain.linearRampToValueAtTime(targetVol, ctx.currentTime + 1.8);
    this.bgmBus = bgmBus;

    // Lush 2.8s warm concert-hall / rainy-night reverb specifically for the music
    const musicReverb = this.createImpulseReverb(ctx, 2.8, 2.3, [
      { ms: 32, gain: 0.3, pan: -0.5 },
      { ms: 58, gain: 0.24, pan: 0.5 },
    ]);
    this.bgmReverb = musicReverb;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.62;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.55;

    bgmBus.connect(dryGain);
    dryGain.connect(dest);
    bgmBus.connect(musicReverb);
    musicReverb.connect(wetGain);
    wetGain.connect(dest);

    // 8-bar wistful rainy-night chord progression (D minor 9 -> Bb maj7 -> Gm9 -> Asus4 -> Fmaj7 -> C/E -> Dm9 -> Am7)
    // MIDI note numbers
    const chords = [
      { bass: 38, pad: [50, 57, 60, 64], melody: [69, 72, 74, 76, 81] }, // Dm9
      { bass: 46, pad: [53, 57, 62, 65], melody: [69, 70, 74, 77, 81] }, // Bbmaj7
      { bass: 43, pad: [50, 55, 58, 62], melody: [67, 69, 74, 77, 79] }, // Gm9
      { bass: 45, pad: [52, 57, 62, 64], melody: [69, 72, 74, 76, 79] }, // Asus4 -> A
      { bass: 41, pad: [53, 57, 60, 64], melody: [72, 74, 76, 79, 81] }, // Fmaj7
      { bass: 40, pad: [52, 55, 60, 62], melody: [67, 72, 74, 76, 79] }, // C(add9)/E
      { bass: 38, pad: [50, 53, 57, 64], melody: [69, 72, 74, 76, 81] }, // Dm9
      { bass: 45, pad: [52, 55, 60, 64], melody: [67, 69, 72, 76, 79] }, // Am7
    ];

    // Gentle 64 BPM (1 eighth-note step = ~468ms, 8 steps per bar)
    const stepMs = 468;

    const tickMusic = () => {
      if (this.ctx && this.bgmBus && this.bgmEnabled && !this.muted && this.ctx.state === 'running') {
        const barIdx = Math.floor(this.bgmStep / 8) % chords.length;
        const beatInBar = this.bgmStep % 8;
        const chord = chords[barIdx];
        const now = this.ctx.currentTime + 0.04;

        if (beatInBar === 0) {
          // Warm swelling night pad + soft bass on bar downbeat
          this.playWarmPadChord(this.ctx, this.bgmBus, chord.pad, now, (stepMs * 8) / 1000);
          this.playFeltPianoNote(this.ctx, this.bgmBus, chord.bass, now, 0.22, 3.4, -0.15);
          // Delicate rolled root-fifth arpeggio
          this.playFeltPianoNote(this.ctx, this.bgmBus, chord.pad[0] + 12, now + 0.06, 0.14, 2.6, -0.2);
        } else if (beatInBar === 2) {
          this.playFeltPianoNote(this.ctx, this.bgmBus, chord.pad[2] + 12, now + (Math.random() - 0.5) * 0.015, 0.12, 2.2, 0.15);
        } else if (beatInBar === 3 && Math.random() < 0.72) {
          const m = chord.melody[Math.floor(Math.random() * chord.melody.length)];
          this.playFeltPianoNote(this.ctx, this.bgmBus, m, now + 0.01, 0.11, 2.5, 0.28);
        } else if (beatInBar === 4) {
          this.playFeltPianoNote(this.ctx, this.bgmBus, chord.pad[1] + 12, now, 0.11, 2.4, -0.1);
          if (Math.random() < 0.55) {
            this.playFeltPianoNote(this.ctx, this.bgmBus, chord.pad[3] + 12, now + 0.09, 0.09, 2.2, 0.22);
          }
        } else if (beatInBar === 6 && Math.random() < 0.8) {
          // Subtle pentatonic Hangzhou raindrop reply note in upper register
          const m = chord.melody[(barIdx + beatInBar) % chord.melody.length];
          this.playFeltPianoNote(this.ctx, this.bgmBus, m, now + (Math.random() - 0.5) * 0.02, 0.125, 2.8, 0.32);
        } else if (beatInBar === 7 && Math.random() < 0.42) {
          const m = chord.melody[Math.floor(Math.random() * 3)];
          this.playFeltPianoNote(this.ctx, this.bgmBus, m, now + 0.02, 0.085, 2.0, -0.22);
        }

        this.bgmStep = (this.bgmStep + 1) % (chords.length * 8);
      }

      this.bgmTimer = window.setTimeout(tickMusic, stepMs);
    };

    // Start first chord immediately
    tickMusic();
  }

  private midiToFreq(midi: number): number {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  private playFeltPianoNote(
    ctx: AudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    velocity: number,
    duration: number,
    pan: number
  ): void {
    const freq = this.midiToFreq(midi);

    // Warm felt-piano body: fundamental sine + soft 2nd & 3rd overtones filtered with gentle wooden warmth
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, time);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2.0, time);
    osc2.detune.value = (Math.random() - 0.5) * 4;

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.18, time);
    g2.gain.exponentialRampToValueAtTime(0.001, time + duration * 0.45);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(3200, freq * 5.2), time);
    lp.frequency.exponentialRampToValueAtTime(Math.max(380, freq * 1.4), time + duration * 0.6);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(velocity, time + 0.018);
    env.gain.exponentialRampToValueAtTime(velocity * 0.32, time + duration * 0.35);
    env.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(env);
    env.connect(panner);
    panner.connect(dest);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration + 0.06);
    osc2.stop(time + duration + 0.06);
  }

  private playWarmPadChord(
    ctx: AudioContext,
    dest: AudioNode,
    midis: number[],
    time: number,
    barDuration: number
  ): void {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, time);
    lp.frequency.linearRampToValueAtTime(680, time + barDuration * 0.5);
    lp.frequency.linearRampToValueAtTime(390, time + barDuration * 1.05);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.048, time + barDuration * 0.38);
    env.gain.linearRampToValueAtTime(0.04, time + barDuration * 0.78);
    env.gain.exponentialRampToValueAtTime(0.0001, time + barDuration * 1.18);

    lp.connect(env);
    env.connect(dest);

    midis.forEach((m, idx) => {
      const freq = this.midiToFreq(m);
      const oA = ctx.createOscillator();
      const oB = ctx.createOscillator();
      oA.type = 'sawtooth';
      oB.type = 'triangle';
      oA.frequency.value = freq;
      oB.frequency.value = freq;
      oA.detune.value = -5 + idx * 1.5;
      oB.detune.value = 5 - idx * 1.2;

      const noteGain = ctx.createGain();
      noteGain.gain.value = 0.24;

      const pan = ctx.createStereoPanner();
      pan.pan.value = (idx / Math.max(1, midis.length - 1) - 0.5) * 0.6;

      oA.connect(noteGain);
      oB.connect(noteGain);
      noteGain.connect(pan);
      pan.connect(lp);

      oA.start(time);
      oB.start(time);
      oA.stop(time + barDuration * 1.22);
      oB.stop(time + barDuration * 1.22);
    });
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.95, this.ctx.currentTime, 0.04);
    }
  }

  public setBgmEnabled(enabled: boolean): void {
    this.bgmEnabled = enabled;
    this.updateBgmGain();
  }

  public setBgmVolume(vol: number): void {
    this.bgmVolume = Math.max(0, Math.min(1, vol));
    this.updateBgmGain();
  }

  private updateBgmGain(): void {
    if (!this.ctx || !this.bgmBus) return;
    const target = this.bgmEnabled ? this.bgmVolume * 0.52 : 0.0001;
    this.bgmBus.gain.setTargetAtTime(target, this.ctx.currentTime, 0.14);
  }

  public updateAmbience(
    rain: number,
    activeHumWeight: number,
    orbEnabled: boolean,
    orbU: number,
    orbZ: number,
    orbPower: number,
    cameraMode: CameraMode
  ): void {
    this.rainLevel = rain;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    if (this.rainBedGain && this.rainHighFilter && this.rainRumbleGain) {
      const rNorm = Math.max(0, Math.min(1.5, rain));
      const isCctv = cameraMode === 'cctv';
      const bedAmp = rNorm <= 0.01 ? 0 : (0.032 + rNorm * 0.12) * (isCctv ? 0.55 : 1.0);
      const rumbleAmp = rNorm <= 0.01 ? 0 : (0.038 + rNorm * 0.095) * (isCctv ? 0.4 : 1.0);
      this.rainBedGain.gain.setTargetAtTime(bedAmp, now, 0.08);
      this.rainRumbleGain.gain.setTargetAtTime(rumbleAmp, now, 0.08);
      this.rainHighFilter.frequency.setTargetAtTime(isCctv ? 1800 : 2800 + rNorm * 2400, now, 0.1);
    }

    if (this.humGain) {
      const targetHum = Math.min(0.016, activeHumWeight * 0.0045);
      this.humGain.gain.setTargetAtTime(targetHum, now, 0.15);
    }

    if (this.orbGain && this.orbPanner && this.orbOsc && this.orbOsc2 && this.orbFilter) {
      if (orbEnabled) {
        const distAtten = Math.max(0.2, Math.min(1.0, 5.5 / (orbZ + 1.5)));
        const targetAmp = Math.min(0.055, 0.018 * orbPower * distAtten);
        this.orbGain.gain.setTargetAtTime(targetAmp, now, 0.06);
        this.orbPanner.pan.setTargetAtTime((orbU * 2 - 1) * 0.75, now, 0.05);
        const pitch = 132 + (1 - Math.min(1, orbZ / 20)) * 34;
        this.orbOsc.frequency.setTargetAtTime(pitch, now, 0.08);
        this.orbOsc2.frequency.setTargetAtTime(pitch * 2.005, now, 0.08);
        this.orbFilter.frequency.setTargetAtTime(280 + distAtten * 460, now, 0.08);
      } else {
        this.orbGain.gain.setTargetAtTime(0, now, 0.08);
      }
    }

    if (this.cctvGain) {
      this.cctvGain.gain.setTargetAtTime(cameraMode === 'cctv' ? 0.015 : 0, now, 0.06);
    }
  }

  // =========================================================================
  // REALISTIC, LOUD & ULTRA-CRISP PHYSICAL SWITCH SOUND ENGINE
  // =========================================================================
  public playLampToggle(type: LampType, turningOn: boolean, panU = 0.5, isFar = false): void {
    this.unlock();
    const ctx = this.ctx;
    if (!ctx || !this.compressor || !this.reverbSend || !this.noiseBuffer || this.muted) return;

    const now = ctx.currentTime;
    const pan = (panU * 2 - 1) * 0.72;

    // Clean dry switch bus — ZERO boomy mud, ZERO synthetic glassy resonance
    const outBus = ctx.createGain();
    outBus.gain.value = isFar ? 0.76 : 1.15;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = type === 'sodium' || type === 'led' ? 140 : 210;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3200;
    presence.Q.value = 0.9;
    presence.gain.value = isFar ? 1.5 : 3.2;

    const distFilter = ctx.createBiquadFilter();
    distFilter.type = 'lowpass';
    distFilter.frequency.value = isFar ? 5500 : 14000;

    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;

    outBus.connect(hp);
    hp.connect(presence);
    presence.connect(distFilter);
    distFilter.connect(panner);
    panner.connect(this.compressor);

    // Very subtle natural outdoor air (8% wet) so the mechanical click stays dry & real
    const wetAmt = ctx.createGain();
    wetAmt.gain.value = isFar ? 0.24 : 0.08;
    panner.connect(wetAmt);
    wetAmt.connect(this.reverbSend);

    // 1. Trigger real CC0 recorded mechanical switch sample (wall switch vs vintage outdoor switch)
    const isHeavy = type === 'sodium' || type === 'led';
    const customBuf = isHeavy
      ? (turningOn ? this.customBreakerOn || this.customSwitchOn : this.customBreakerOff || this.customSwitchOff)
      : (turningOn ? this.customSwitchOn : this.customSwitchOff);
    const bufKey = `${isHeavy ? 'breaker' : 'rocker'}_${turningOn ? 'on' : 'off'}`;
    const swBuf = customBuf || this.switchBuffers[bufKey];
    if (swBuf) {
      const src = ctx.createBufferSource();
      src.buffer = swBuf;
      // Natural tiny playback variation (±2.5%) so repeated clicks never sound robotic
      const typeRate =
        type === 'incandescent' ? 1.02 : type === 'fluorescent' ? 0.99 : type === 'led' ? 1.04 : 0.96;
      src.playbackRate.value = typeRate * (0.985 + Math.random() * 0.03);

      const g = ctx.createGain();
      g.gain.value = customBuf ? 1.25 : 1.0;
      src.connect(g);
      g.connect(outBus);
      src.start(now);
    }

    if (!turningOn) return;

    // 2. Subtle authentic fixture ignition sounds (dry static ticks & gentle transformer hum, NO glass pings!)
    if (type === 'fluorescent') {
      // Dry micro-static starter ticks synced to visual flicker + faint 100Hz ballast hum
      const strikes = [0.04, 0.165, 0.305, 0.405];
      strikes.forEach((delay, idx) => {
        const t = now + delay;
        const isFinal = idx === strikes.length - 1;
        this.fireTransientClick(ctx, outBus, t, isFinal ? 3600 : 4800, 0.85, 0.0045, isFinal ? 0.26 : 0.18);
      });

      const buzz = ctx.createOscillator();
      const bg = ctx.createGain();
      const blp = ctx.createBiquadFilter();
      buzz.type = 'sawtooth';
      buzz.frequency.value = 100;
      blp.type = 'lowpass';
      blp.frequency.value = 260;
      bg.gain.setValueAtTime(0.0001, now + 0.04);
      bg.gain.linearRampToValueAtTime(0.055, now + 0.12);
      bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
      buzz.connect(blp);
      blp.connect(bg);
      bg.connect(outBus);
      buzz.start(now + 0.04);
      buzz.stop(now + 0.7);
    } else if (type === 'sodium') {
      // Soft rising warm sodium ballast hum over ~1.8s (subtle, zero metallic ping)
      const osc = ctx.createOscillator();
      const filt = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(100, now + 0.02);
      filt.type = 'lowpass';
      filt.frequency.setValueAtTime(180, now + 0.02);
      filt.frequency.linearRampToValueAtTime(320, now + 0.7);
      filt.frequency.linearRampToValueAtTime(200, now + 1.9);
      g.gain.setValueAtTime(0.0001, now + 0.02);
      g.gain.linearRampToValueAtTime(0.06, now + 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.95);
      osc.connect(filt);
      filt.connect(g);
      g.connect(outBus);
      osc.start(now + 0.02);
      osc.stop(now + 2.0);
    }
  }

  private fireTransientClick(
    ctx: AudioContext,
    dest: AudioNode,
    time: number,
    freq: number,
    q: number,
    decaySec: number,
    peakGain: number
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;

    const g = ctx.createGain();
    g.gain.setValueAtTime(peakGain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + decaySec);

    src.connect(bp);
    bp.connect(g);
    g.connect(dest);
    src.start(time, Math.random() * 2.8, decaySec + 0.01);
  }

  public playCameraSwitch(toCctv: boolean): void {
    this.unlock();
    const ctx = this.ctx;
    if (!ctx || !this.compressor || !this.noiseBuffer || this.muted) return;
    const now = ctx.currentTime;

    const swBuf = this.switchBuffers[toCctv ? 'rocker_on' : 'rocker_off'];
    if (swBuf) {
      const src = ctx.createBufferSource();
      src.buffer = swBuf;
      src.playbackRate.value = 1.2;
      const g = ctx.createGain();
      g.gain.value = 0.72;
      src.connect(g);
      g.connect(this.compressor);
      src.start(now);
    }

    if (toCctv) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      osc.type = 'square';
      osc.frequency.value = 1560;
      lp.type = 'lowpass';
      lp.frequency.value = 2800;
      g.gain.setValueAtTime(0.035, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.compressor);
      osc.start(now + 0.02);
      osc.stop(now + 0.11);
    }
  }

  public dispose(): void {
    if (this.patterTimer !== null) {
      clearTimeout(this.patterTimer);
      this.patterTimer = null;
    }
    if (this.bgmTimer !== null) {
      clearTimeout(this.bgmTimer);
      this.bgmTimer = null;
    }
    void this.bgmReverb?.disconnect();
    void this.ctx?.close();
    this.ctx = null;
  }
}
