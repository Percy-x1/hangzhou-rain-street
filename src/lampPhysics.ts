import * as THREE from 'three/webgpu';
import type { CameraMode, LampType, LightMeta, OrbState, WeatherState } from './types';

export interface LampRuntime {
  meta: LightMeta;
  /** User slider target (0..2.0) */
  target: number;
  /** Physical effective brightness k (0..2.0) */
  effectiveK: number;
  /** Physical color tint multiplier (r, g, b) relative to neutral 1,1,1 */
  tint: THREE.Vector3;
  /** Internal warm-up progress (0..1) for sodium / incandescent */
  warmup: number;
  /** Time since switch-on from dark (seconds) for fluorescent flicker & sodium ramp */
  onTimer: number;
  /** Was previously off */
  wasOff: boolean;
}

export class LampPhysicsController {
  public readonly lamps: LampRuntime[];
  private seqActive = false;
  private seqTimer = 0;
  private seqOrder: number[] = [];

  constructor(metas: LightMeta[]) {
    this.lamps = metas.map((meta) => ({
      meta,
      target: meta.default_intensity,
      effectiveK: meta.default_intensity,
      tint: new THREE.Vector3(1, 1, 1),
      warmup: meta.default_intensity > 0.01 ? 1.0 : 0.0,
      onTimer: 10.0,
      wasOff: meta.default_intensity <= 0.01,
    }));

    // Order from farthest to nearest by depth_norm ascending (smallest depth_norm = farthest)
    this.seqOrder = this.lamps
      .map((l, idx) => ({ idx, depth: l.meta.depth_norm }))
      .sort((a, b) => a.depth - b.depth)
      .map((x) => x.idx);
  }

  public setTarget(index: number, value: number): void {
    const lamp = this.lamps[index];
    if (!lamp) return;
    if (lamp.wasOff && value > 0.04) {
      lamp.onTimer = 0;
      lamp.wasOff = false;
    } else if (value <= 0.02) {
      lamp.wasOff = true;
    }
    lamp.target = value;
  }

  public allOff(): void {
    this.seqActive = false;
    for (let i = 0; i < this.lamps.length; i++) {
      this.setTarget(i, 0);
    }
  }

  public resetAll(): void {
    this.seqActive = false;
    for (let i = 0; i < this.lamps.length; i++) {
      const lamp = this.lamps[i];
      lamp.target = 1.0;
      lamp.effectiveK = 1.0;
      lamp.warmup = 1.0;
      lamp.onTimer = 10.0;
      lamp.wasOff = false;
      lamp.tint.set(1, 1, 1);
    }
  }

  /** Turn everything off and ignite farthest-to-nearest with authentic physical startup */
  public triggerSequentialIgnite(onSliderSync?: (index: number, value: number) => void): void {
    for (let i = 0; i < this.lamps.length; i++) {
      const lamp = this.lamps[i];
      lamp.target = 0;
      lamp.effectiveK = 0;
      lamp.warmup = 0;
      lamp.onTimer = 0;
      lamp.wasOff = true;
      onSliderSync?.(i, 0);
    }
    this.seqActive = true;
    this.seqTimer = 0;
  }

  public cancelSequence(): void {
    this.seqActive = false;
  }

  public update(
    dt: number,
    onSliderSync?: (index: number, value: number) => void,
    onLampIgnited?: (index: number) => void
  ): void {
    const clampedDt = Math.min(dt, 0.05);

    if (this.seqActive) {
      this.seqTimer += clampedDt;
      const stepDelay = 0.72;
      let allTriggered = true;
      for (let orderPos = 0; orderPos < this.seqOrder.length; orderPos++) {
        const idx = this.seqOrder[orderPos];
        const triggerTime = 0.22 + orderPos * stepDelay;
        if (this.seqTimer >= triggerTime) {
          if (this.lamps[idx].target < 0.5) {
            this.setTarget(idx, 1.0);
            onSliderSync?.(idx, 1.0);
            onLampIgnited?.(idx);
          }
        } else {
          allTriggered = false;
        }
      }
      if (allTriggered) {
        this.seqActive = false;
      }
    }

    for (const lamp of this.lamps) {
      this.stepLamp(lamp, clampedDt);
    }
  }

  private stepLamp(lamp: LampRuntime, dt: number): void {
    const type: LampType = lamp.meta.type;
    const target = lamp.target;

    if (target <= 0.005) {
      // Cool-down curve
      const coolRate = type === 'incandescent' ? 6.5 : type === 'sodium' ? 3.2 : 16.0;
      lamp.effectiveK += (0 - lamp.effectiveK) * Math.min(1, dt * coolRate);
      lamp.warmup = Math.max(0, lamp.warmup - dt * (type === 'sodium' ? 0.8 : 3.5));
      if (lamp.effectiveK < 0.001) lamp.effectiveK = 0;
      lamp.tint.set(1, 1, 1);
      return;
    }

    lamp.onTimer += dt;

    if (type === 'sodium') {
      // High-pressure sodium lamp: ~2.0s warmup from deep red -> amber -> full warm orange
      const rampSec = 2.0;
      lamp.warmup = Math.min(1.0, lamp.warmup + dt / rampSec);
      const w = lamp.warmup;
      // Smooth S-curve intensity climb
      const curve = w * w * (3 - 2 * w);
      const desiredK = target * (0.14 + 0.86 * curve);
      lamp.effectiveK += (desiredK - lamp.effectiveK) * Math.min(1, dt * 8.0);
      // Red-to-orange color shift relative to nominal base orange (1,1,1)
      const gShift = 0.36 + 0.64 * Math.pow(w, 0.72);
      const bShift = 0.14 + 0.86 * Math.pow(w, 1.25);
      lamp.tint.set(1.0 + 0.18 * (1 - w), gShift, bShift);
    } else if (type === 'fluorescent') {
      // Ballast strike flicker over first 0.55s after turning on from dark
      let flicker = 1.0;
      const t = lamp.onTimer;
      if (t < 0.55) {
        if (t < 0.06) flicker = 0.85;
        else if (t < 0.13) flicker = 0.06;
        else if (t < 0.21) flicker = 0.95;
        else if (t < 0.27) flicker = 0.12;
        else if (t < 0.34) flicker = 0.72;
        else if (t < 0.39) flicker = 0.22;
        else flicker = 0.92 + 0.08 * Math.sin(t * 90);
      }
      const desiredK = target * flicker;
      lamp.effectiveK += (desiredK - lamp.effectiveK) * Math.min(1, dt * 28.0);
      lamp.warmup = 1.0;
      // Slightly cooler/greener on cold strike
      const strikeTint = t < 0.5 ? 0.94 : 1.0;
      lamp.tint.set(strikeTint, 1.0, 1.0);
    } else if (type === 'incandescent') {
      // Smooth tungsten filament thermal inertia + Planckian reddening when dimmed below 1.0
      lamp.effectiveK += (target - lamp.effectiveK) * Math.min(1, dt * 8.5);
      lamp.warmup = 1.0;
      const dimFrac = Math.max(0.0, Math.min(1.0, lamp.effectiveK));
      // At k=1.0 -> exact (1,1,1); as k drops toward 0 -> warmer redder tungsten glow
      const rShift = 1.0 + 0.24 * (1 - dimFrac);
      const gShift = 0.52 + 0.48 * Math.pow(dimFrac, 0.42);
      const bShift = 0.22 + 0.78 * Math.pow(dimFrac, 0.82);
      lamp.tint.set(rShift, gShift, bShift);
    } else {
      // LED: crisp fast response
      lamp.effectiveK += (target - lamp.effectiveK) * Math.min(1, dt * 18.0);
      lamp.warmup = 1.0;
      lamp.tint.set(1, 1, 1);
    }
  }
}

export interface DemoCallbacks {
  setLight: (index: number, value: number) => void;
  igniteSequential: () => void;
  setOrb: (patch: Partial<OrbState>) => void;
  setWeather: (patch: Partial<WeatherState>) => void;
  setCameraMode: (mode: CameraMode) => void;
  setCaption: (text: string | null) => void;
  onStop: () => void;
}

/** Choreographed ~30s showcase mirroring KanaWorks's sequence for Hangzhou */
export class AutoDemoDirector {
  public running = false;
  private t = 0;
  private stage = -1;

  public start(cb: DemoCallbacks): void {
    this.running = true;
    this.t = 0;
    this.stage = -1;
    cb.setCameraMode('photo');
    cb.setOrb({ enabled: false });
    cb.setWeather({ rain: 0.2, fog: 0.12 });
    for (let i = 0; i < 6; i++) cb.setLight(i, 1.0);
  }

  public stop(cb: DemoCallbacks): void {
    if (!this.running) return;
    this.running = false;
    cb.setCaption(null);
    cb.onStop();
  }

  public update(dt: number, cb: DemoCallbacks): void {
    if (!this.running) return;
    this.t += Math.min(dt, 0.05);
    const t = this.t;

    // 0..2.2s: Hero original image
    if (t < 2.2) {
      if (this.stage !== 0) {
        this.stage = 0;
        cb.setCaption('单张 AI 生成的老杭州雨后街景 · Three.js WebGPU 实时重打光');
      }
      return;
    }

    // 2.2..6.5s: Switch off lights one by one (nearest to farthest)
    if (t < 6.5) {
      if (this.stage !== 1) {
        this.stage = 1;
        cb.setCaption('逐盏熄灭街区 6 路独立光源…');
      }
      const offOrder = [0, 1, 3, 2, 4, 5]; // sign, door, window, fridge, sodium, far_led
      const local = t - 2.2;
      for (let k = 0; k < offOrder.length; k++) {
        if (local > k * 0.62) {
          cb.setLight(offOrder[k], 0);
        }
      }
      return;
    }

    // 6.5..13.5s: Ignite farthest-to-nearest with sodium 3s ramp & fluorescent flicker
    if (t < 13.5) {
      if (this.stage !== 2) {
        this.stage = 2;
        cb.setCaption('由远及近重新点亮 · 钠灯缓亮与招牌启动闪烁');
        cb.igniteSequential();
      }
      return;
    }

    // 13.5..21.0s: 3D Light Orb sweeping across shutters, sign & wet road
    if (t < 21.0) {
      if (this.stage !== 3) {
        this.stage = 3;
        cb.setCaption('拖拽 3D 光球重照街角 · GGX 湿面高光与接触阴影');
        // Dim scene lights slightly so orb drama pops
        for (let i = 0; i < 6; i++) cb.setLight(i, 0.35);
      }
      const p = (t - 13.5) / 7.5;
      const u = 0.12 + 0.56 * (0.5 - 0.5 * Math.cos(p * Math.PI * 2.0));
      const v = 0.48 + 0.18 * Math.sin(p * Math.PI * 3.0);
      const colorHex = p < 0.52 ? '#fff4dc' : '#ff5268';
      cb.setOrb({ enabled: true, u, v, colorHex, power: 1.45, depthOffset: 0.7 });
      return;
    }

    // 21.0..26.5s: Restore lights + heavy rain & Jiangnan mist
    if (t < 26.5) {
      if (this.stage !== 4) {
        this.stage = 4;
        cb.setCaption('调大江南雨势与烟雨雾气 · 逆光雨丝散射');
        cb.setOrb({ enabled: false });
        for (let i = 0; i < 6; i++) cb.setLight(i, 1.0);
      }
      const p = Math.min(1, (t - 21.0) / 3.0);
      cb.setWeather({ rain: 0.25 + 1.05 * p, fog: 0.15 + 0.72 * p });
      return;
    }

    // 26.5..31.0s: CCTV Mode
    if (t < 31.0) {
      if (this.stage !== 5) {
        this.stage = 5;
        cb.setCaption('切换街角监控镜头 · 640×360 桶形畸变与扫描线');
        cb.setCameraMode('cctv');
      }
      return;
    }

    // Finish cleanly back in photo mode
    cb.setCameraMode('photo');
    cb.setWeather({ rain: 0.25, fog: 0.15 });
    cb.setOrb({ enabled: false });
    this.stop(cb);
  }
}
