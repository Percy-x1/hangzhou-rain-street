import type { CameraMode, LightMeta, OrbState, WeatherState } from './types';

export interface AudioTimelineEvent {
  time: number;
  kind: 'lamp' | 'camera' | 'orb';
  lampType?: LightMeta['type'];
  turningOn?: boolean;
  panU?: number;
  isFar?: boolean;
  toCctv?: boolean;
}

export interface AudioTimelineExport {
  duration: number;
  fps: number;
  events: AudioTimelineEvent[];
  rainCurve: Array<{ t: number; v: number }>;
  cctvWindows: Array<{ start: number; end: number }>;
}

export interface CaptureHooks {
  canvas: HTMLCanvasElement;
  lights: LightMeta[];
  setLight: (index: number, value: number, playAudio?: boolean) => void;
  allOff: () => void;
  igniteSequential: () => void;
  resetAll: () => void;
  setOrb: (patch: Partial<OrbState>) => void;
  setWeather: (patch: Partial<WeatherState>) => void;
  setCameraMode: (mode: CameraMode) => void;
  setCaption: (text: string | null) => void;
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

interface CursorWaypoint {
  t: number;
  x: number;
  y: number;
  visible?: boolean;
}

interface ScheduledAction {
  t: number;
  done: boolean;
  ripple?: boolean;
  run: () => void;
}

export class CaptureDirector {
  public readonly duration = 34.0;
  private cursorEl: HTMLDivElement;
  private rippleEl: HTMLDivElement;
  private fadeEl: HTMLDivElement;

  private waypoints: CursorWaypoint[] = [];
  private actions: ScheduledAction[] = [];
  private events: AudioTimelineEvent[] = [];
  private rainCurve: Array<{ t: number; v: number }> = [];
  private cctvWindows: Array<{ start: number; end: number }> = [];
  private rippleStart = -10;
  private rippleX = 0;
  private rippleY = 0;

  private hooks: CaptureHooks;

  constructor(hooks: CaptureHooks) {
    this.hooks = hooks;

    // Create realistic macOS-style vector pointer cursor overlay for 1080p capture
    const cursor = document.createElement('div');
    cursor.id = 'scripted-cursor';
    cursor.innerHTML = `<svg width="24" height="28" viewBox="0 0 24 28" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M2.5 1.8L2.5 22.8L7.6 17.8L11.4 25.4L14.5 23.9L10.7 16.3L17.8 16.3L2.5 1.8Z" fill="#0B0C10" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>`;
    document.body.appendChild(cursor);
    this.cursorEl = cursor;

    const ripple = document.createElement('div');
    ripple.id = 'cursor-ripple';
    document.body.appendChild(ripple);
    this.rippleEl = ripple;

    const fade = document.createElement('div');
    fade.id = 'capture-fade';
    document.body.appendChild(fade);
    this.fadeEl = fade;

    this.buildStoryboard();
  }

  private canvasPt(u: number, vImg: number): { x: number; y: number } {
    const r = this.hooks.canvas.getBoundingClientRect();
    return {
      x: r.left + r.width * u,
      y: r.top + r.height * vImg,
    };
  }

  private elCenter(selector: string): { x: number; y: number } {
    const el = document.querySelector(selector);
    if (!el) return { x: 160, y: 800 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
  }

  private sliderPos(selector: string, normFrac: number): { x: number; y: number } {
    const el = document.querySelector(selector);
    if (!el) return { x: 160, y: 800 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * Math.max(0.02, Math.min(0.98, normFrac)), y: r.top + r.height * 0.5 };
  }

  public logLampAudio(index: number, turningOn: boolean, timeSec: number): void {
    const l = this.hooks.lights[index];
    if (!l) return;
    this.events.push({
      time: Number(timeSec.toFixed(4)),
      kind: 'lamp',
      lampType: l.type,
      turningOn,
      panU: l.uv[0],
      isFar: l.id === 'far_led',
    });
  }

  private buildStoryboard(): void {
    const h = this.hooks;

    // Exact screen coordinates for each of the 6 Hangzhou lights in the photo
    const signPt = this.canvasPt(0.236, 0.308);
    const doorPt = this.canvasPt(0.363, 0.433);
    const winPt = this.canvasPt(0.355, 0.198);
    const fridgePt = this.canvasPt(0.552, 0.59);
    const sodiumPt = this.canvasPt(0.768, 0.201);
    const farPt = this.canvasPt(0.866, 0.429);

    const btnSeqOn = this.elCenter('#btn-seq-on');
    const btnAllOff = this.elCenter('#btn-all-off');
    const btnOrb = this.elCenter('#btn-orb-toggle');
    const btnReset = this.elCenter('#btn-reset');
    const coralSwatch = this.elCenter('.swatch[data-color="#ff5268"]');
    const btnCctv = this.elCenter('#btn-cam-cctv');
    const btnPhoto = this.elCenter('#btn-cam-photo');

    const rainStart = this.sliderPos('#slider-rain', 0.32 / 1.5);
    const rainEnd = this.sliderPos('#slider-rain', 1.32 / 1.5);
    const fogStart = this.sliderPos('#slider-fog', 0.15 / 1.2);
    const fogEnd = this.sliderPos('#slider-fog', 0.78 / 1.2);

    const orbA = this.canvasPt(0.29, 0.55);
    const orbB = this.canvasPt(0.41, 0.61);
    const orbC = this.canvasPt(0.46, 0.46);
    const orbD = this.canvasPt(0.58, 0.62);
    const orbE = this.canvasPt(0.72, 0.67);
    const orbF = this.canvasPt(0.62, 0.72);

    // Rain curve for offline stereo audio engine
    this.rainCurve = [
      { t: 0.0, v: 0.32 },
      { t: 23.6, v: 0.32 },
      { t: 25.0, v: 1.32 },
      { t: 32.0, v: 1.32 },
      { t: 34.0, v: 0.45 },
    ];
    this.cctvWindows = [{ start: 28.0, end: 32.0 }];

    // Smooth cursor waypoints
    this.waypoints = [
      { t: 0.0, x: 960, y: 540, visible: false },
      { t: 1.7, x: 520, y: 420, visible: false },
      { t: 1.85, x: 490, y: 410, visible: true },
      // Click 6 lamps directly in the photo!
      { t: 2.35, x: signPt.x, y: signPt.y, visible: true },
      { t: 2.55, x: signPt.x, y: signPt.y, visible: true },
      { t: 3.3, x: doorPt.x, y: doorPt.y, visible: true },
      { t: 3.5, x: doorPt.x, y: doorPt.y, visible: true },
      { t: 4.25, x: winPt.x, y: winPt.y, visible: true },
      { t: 4.45, x: winPt.x, y: winPt.y, visible: true },
      { t: 5.25, x: fridgePt.x, y: fridgePt.y, visible: true },
      { t: 5.45, x: fridgePt.x, y: fridgePt.y, visible: true },
      { t: 6.3, x: sodiumPt.x, y: sodiumPt.y, visible: true },
      { t: 6.5, x: sodiumPt.x, y: sodiumPt.y, visible: true },
      { t: 7.3, x: farPt.x, y: farPt.y, visible: true },
      { t: 7.55, x: farPt.x, y: farPt.y, visible: true },

      // Move to "逐盏点亮" button
      { t: 8.3, x: btnSeqOn.x, y: btnSeqOn.y, visible: true },
      { t: 8.65, x: btnSeqOn.x, y: btnSeqOn.y, visible: true },
      { t: 9.4, x: 420, y: 820, visible: true },
      { t: 14.0, x: 420, y: 820, visible: true },

      // Move to "全部熄灭" then "开启光球"
      { t: 14.6, x: btnAllOff.x, y: btnAllOff.y, visible: true },
      { t: 14.8, x: btnAllOff.x, y: btnAllOff.y, visible: true },
      { t: 15.25, x: btnOrb.x, y: btnOrb.y, visible: true },
      { t: 15.45, x: btnOrb.x, y: btnOrb.y, visible: true },

      // Drag warm-white 3D Light Orb across shutters, door, crate & wet curb
      { t: 16.0, x: orbA.x, y: orbA.y, visible: true },
      { t: 17.5, x: orbB.x, y: orbB.y, visible: true },
      { t: 18.8, x: orbC.x, y: orbC.y, visible: true },

      // Switch to coral-red swatch & glide down wet Hangzhou alley
      { t: 19.4, x: coralSwatch.x, y: coralSwatch.y, visible: true },
      { t: 19.6, x: coralSwatch.x, y: coralSwatch.y, visible: true },
      { t: 20.1, x: orbD.x, y: orbD.y, visible: true },
      { t: 21.6, x: orbE.x, y: orbE.y, visible: true },
      { t: 22.8, x: orbF.x, y: orbF.y, visible: true },

      // Reset & drag Rain + Fog sliders
      { t: 23.4, x: btnReset.x, y: btnReset.y, visible: true },
      { t: 23.6, x: btnReset.x, y: btnReset.y, visible: true },
      { t: 24.0, x: rainStart.x, y: rainStart.y, visible: true },
      { t: 25.1, x: rainEnd.x, y: rainEnd.y, visible: true },
      { t: 25.6, x: fogStart.x, y: fogStart.y, visible: true },
      { t: 26.7, x: fogEnd.x, y: fogEnd.y, visible: true },

      // Switch to CCTV mode
      { t: 27.9, x: btnCctv.x, y: btnCctv.y, visible: true },
      { t: 28.2, x: btnCctv.x, y: btnCctv.y, visible: true },
      { t: 29.0, x: 460, y: 920, visible: true },
      { t: 31.4, x: 460, y: 920, visible: true },

      // Back to Photo mode for crisp outro
      { t: 31.95, x: btnPhoto.x, y: btnPhoto.y, visible: true },
      { t: 32.15, x: btnPhoto.x, y: btnPhoto.y, visible: true },
      { t: 32.8, x: 520, y: 880, visible: false },
      { t: 34.0, x: 520, y: 880, visible: false },
    ];

    const addAct = (t: number, ripple: boolean, run: () => void) => {
      this.actions.push({ t, done: false, ripple, run });
    };

    // Captions & discrete click events
    addAct(0.05, false, () => {
      h.resetAll();
      h.setWeather({ rain: 0.32, fog: 0.15 });
      h.setCaption('单张 AI 生成的老杭州雨后街景 · Three.js WebGPU 实时重打光');
    });

    addAct(2.15, false, () => h.setCaption('直接点击画面灯光，逐盏熄灭 6 路独立光源'));
    addAct(2.4, true, () => {
      h.setLight(0, 0);
      this.logLampAudio(0, false, 2.4);
    });
    addAct(3.35, true, () => {
      h.setLight(1, 0);
      this.logLampAudio(1, false, 3.35);
    });
    addAct(4.3, true, () => {
      h.setLight(3, 0);
      this.logLampAudio(3, false, 4.3);
    });
    addAct(5.3, true, () => {
      h.setLight(2, 0);
      this.logLampAudio(2, false, 5.3);
    });
    addAct(6.35, true, () => {
      h.setLight(4, 0);
      this.logLampAudio(4, false, 6.35);
    });
    addAct(7.35, true, () => {
      h.setLight(5, 0);
      this.logLampAudio(5, false, 7.35);
    });

    // Sequential ignite
    addAct(8.45, true, () => {
      h.setCaption('由远及近依次点亮 · 钠灯缓亮与招牌起辉闪烁');
      h.igniteSequential();
    });

    // 3D Light Orb
    addAct(14.7, true, () => {
      h.allOff();
      this.logLampAudio(4, false, 14.7);
    });
    addAct(15.35, true, () => {
      h.setCaption('拖拽 3D 光球重照街角 · GGX 湿面高光与 24 步接触阴影');
      h.setOrb({ enabled: true, u: 0.29, v: 1 - 0.55, colorHex: '#fff4dc', power: 1.45, depthOffset: 0.65 });
      this.events.push({ time: 15.35, kind: 'orb', turningOn: true, panU: 0.29 });
    });
    addAct(19.5, true, () => {
      h.setOrb({ colorHex: '#ff5268', power: 1.55 });
      this.events.push({ time: 19.5, kind: 'orb', turningOn: true, panU: 0.55 });
    });

    // Reset + Heavy Rain & Fog
    addAct(23.5, true, () => {
      h.resetAll();
      h.setWeather({ rain: 0.32, fog: 0.15 });
      h.setCaption('调大江南雨势与烟雨雾气 · 8 层景深逆光雨丝');
      this.logLampAudio(0, true, 23.5);
    });

    // CCTV Mode
    addAct(28.0, true, () => {
      h.setCameraMode('cctv');
      h.setCaption('切换老城区街角监控镜头 · HZ-CAM-07');
      this.events.push({ time: 28.0, kind: 'camera', toCctv: true });
    });

    // Back to Photo & clean outro
    addAct(32.0, true, () => {
      h.setCameraMode('photo');
      h.setCaption(null);
      this.events.push({ time: 32.0, kind: 'camera', toCctv: false });
    });
  }

  public step(timeSec: number): void {
    // 1. Update cursor position along waypoints
    let cx = 960;
    let cy = 540;
    let vis = false;

    for (let i = 0; i < this.waypoints.length - 1; i++) {
      const a = this.waypoints[i];
      const b = this.waypoints[i + 1];
      if (timeSec >= a.t && timeSec <= b.t) {
        const span = Math.max(0.0001, b.t - a.t);
        const k = easeInOutCubic((timeSec - a.t) / span);
        cx = lerp(a.x, b.x, k);
        cy = lerp(a.y, b.y, k);
        vis = a.visible !== false && b.visible !== false;
        break;
      }
    }

    this.cursorEl.style.opacity = vis ? '1' : '0';
    this.cursorEl.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`;

    // 2. Fire scheduled discrete actions
    for (const act of this.actions) {
      if (!act.done && timeSec >= act.t) {
        act.done = true;
        act.run();
        if (act.ripple) {
          this.rippleStart = timeSec;
          this.rippleX = cx;
          this.rippleY = cy;
        }
      }
    }

    // 3. Continuous drag animations (3D Light Orb + Rain/Fog sliders)
    const rect = this.hooks.canvas.getBoundingClientRect();
    if (timeSec >= 16.0 && timeSec <= 18.85) {
      const u = Math.max(0.02, Math.min(0.98, (cx - rect.left) / rect.width));
      const vThree = Math.max(0.02, Math.min(0.98, 1.0 - (cy - rect.top) / rect.height));
      this.hooks.setOrb({ enabled: true, u, v: vThree });
    } else if (timeSec >= 20.0 && timeSec <= 22.9) {
      const u = Math.max(0.02, Math.min(0.98, (cx - rect.left) / rect.width));
      const vThree = Math.max(0.02, Math.min(0.98, 1.0 - (cy - rect.top) / rect.height));
      this.hooks.setOrb({ enabled: true, u, v: vThree });
    }

    if (timeSec >= 24.0 && timeSec <= 25.15) {
      const k = easeInOutCubic((timeSec - 24.0) / 1.1);
      this.hooks.setWeather({ rain: Number(lerp(0.32, 1.32, k).toFixed(2)) });
    }
    if (timeSec >= 25.6 && timeSec <= 26.75) {
      const k = easeInOutCubic((timeSec - 25.6) / 1.1);
      this.hooks.setWeather({ fog: Number(lerp(0.15, 0.78, k).toFixed(2)) });
    }
    if (timeSec >= 32.0) {
      const k = easeInOutCubic((timeSec - 32.0) / 1.6);
      this.hooks.setWeather({
        rain: Number(lerp(1.32, 0.45, k).toFixed(2)),
        fog: Number(lerp(0.78, 0.2, k).toFixed(2)),
      });
    }

    // 4. Click ripple ring animation (0.35s)
    const ripAge = timeSec - this.rippleStart;
    if (ripAge >= 0 && ripAge < 0.36) {
      const p = ripAge / 0.36;
      const scale = 0.4 + p * 1.4;
      const op = (1 - p) * 0.85;
      this.rippleEl.style.opacity = op.toFixed(3);
      this.rippleEl.style.transform = `translate3d(${(this.rippleX - 16).toFixed(1)}px, ${(this.rippleY - 16).toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
    } else {
      this.rippleEl.style.opacity = '0';
    }

    // 5. Gentle fade-in (0..0.45s) & fade-out (32.7..34.0s)
    let fadeOp = 0;
    if (timeSec < 0.45) {
      fadeOp = 1 - timeSec / 0.45;
    } else if (timeSec > 32.7) {
      fadeOp = Math.min(1, (timeSec - 32.7) / 1.25);
    }
    this.fadeEl.style.opacity = fadeOp.toFixed(3);
  }

  public exportAudioTimeline(fps: number): AudioTimelineExport {
    return {
      duration: this.duration,
      fps,
      events: [...this.events].sort((a, b) => a.time - b.time),
      rainCurve: this.rainCurve,
      cctvWindows: this.cctvWindows,
    };
  }
}
