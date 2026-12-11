import type { CameraMode, LightMeta, OrbState, WeatherState } from './types';

export interface UIHandlers {
  onLightChange: (index: number, value: number) => void;
  onAllOff: () => void;
  onSequentialOn: () => void;
  onReset: () => void;
  onOrbToggle: (enabled: boolean) => void;
  onOrbColor: (hex: string) => void;
  onOrbPower: (power: number) => void;
  onRainChange: (rain: number) => void;
  onFogChange: (fog: number) => void;
  onCameraMode: (mode: CameraMode) => void;
  onToggleDemo: () => void;
  onToggleMute: () => void;
  onBgmToggle: () => void;
  onBgmVolume: (vol: number) => void;
}

export class ControlPanelUI {
  private lightSliders: HTMLInputElement[] = [];
  private lightVals: HTMLSpanElement[] = [];
  private lightDots: HTMLSpanElement[] = [];

  private btnOrbToggle: HTMLButtonElement;
  private sliderOrbPower: HTMLInputElement;
  private swatches: NodeListOf<HTMLButtonElement>;

  private sliderRain: HTMLInputElement;
  private valRain: HTMLSpanElement;
  private sliderFog: HTMLInputElement;
  private valFog: HTMLSpanElement;

  private btnBgmToggle: HTMLButtonElement;
  private sliderBgm: HTMLInputElement;
  private valBgm: HTMLSpanElement;

  private btnCamPhoto: HTMLButtonElement;
  private btnCamCctv: HTMLButtonElement;
  private btnDemo: HTMLButtonElement;

  private panel: HTMLElement;
  private btnExpandFloat: HTMLButtonElement;
  private btnMute: HTMLButtonElement;
  private cctvHud: HTMLElement;
  private cctvClock: HTMLElement;
  private demoCaption: HTMLElement;
  private fpsCounter: HTMLElement;
  private backendBadge: HTMLElement;

  private collapsed = false;

  constructor(lights: LightMeta[], handlers: UIHandlers) {
    this.panel = document.getElementById('control-panel')!;
    this.btnExpandFloat = document.getElementById('btn-expand-float') as HTMLButtonElement;
    this.btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
    this.cctvHud = document.getElementById('cctv-hud')!;
    this.cctvClock = document.getElementById('cctv-clock')!;
    this.demoCaption = document.getElementById('demo-caption')!;
    this.fpsCounter = document.getElementById('fps-counter')!;
    this.backendBadge = document.getElementById('backend-badge')!;

    this.btnOrbToggle = document.getElementById('btn-orb-toggle') as HTMLButtonElement;
    this.sliderOrbPower = document.getElementById('slider-orb-power') as HTMLInputElement;
    this.swatches = document.querySelectorAll<HTMLButtonElement>('.swatch');

    this.sliderRain = document.getElementById('slider-rain') as HTMLInputElement;
    this.valRain = document.getElementById('val-rain') as HTMLSpanElement;
    this.sliderFog = document.getElementById('slider-fog') as HTMLInputElement;
    this.valFog = document.getElementById('val-fog') as HTMLSpanElement;

    this.btnBgmToggle = document.getElementById('btn-bgm-toggle') as HTMLButtonElement;
    this.sliderBgm = document.getElementById('slider-bgm') as HTMLInputElement;
    this.valBgm = document.getElementById('val-bgm') as HTMLSpanElement;

    this.btnCamPhoto = document.getElementById('btn-cam-photo') as HTMLButtonElement;
    this.btnCamCctv = document.getElementById('btn-cam-cctv') as HTMLButtonElement;
    this.btnDemo = document.getElementById('btn-demo') as HTMLButtonElement;

    // Build 6 light slider rows
    const listEl = document.getElementById('lights-list')!;
    listEl.innerHTML = '';

    lights.forEach((light, idx) => {
      const row = document.createElement('div');
      row.className = 'slider-row';

      const labelWrap = document.createElement('div');
      labelWrap.className = 'light-label';

      const dot = document.createElement('span');
      dot.className = 'light-dot';
      dot.style.background = light.color_hex;
      dot.style.color = light.color_hex;

      const name = document.createElement('span');
      name.textContent = light.label;

      labelWrap.append(dot, name);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '2';
      slider.step = '0.02';
      slider.value = String(light.default_intensity);

      const val = document.createElement('span');
      val.className = 'slider-val';
      val.textContent = `${Math.round(light.default_intensity * 100)}%`;

      slider.addEventListener('input', () => {
        const v = parseFloat(slider.value);
        this.updateLightVisual(idx, v);
        handlers.onLightChange(idx, v);
      });

      row.append(labelWrap, slider, val);
      listEl.appendChild(row);

      this.lightSliders.push(slider);
      this.lightVals.push(val);
      this.lightDots.push(dot);
    });

    // Action buttons
    document.getElementById('btn-all-off')!.addEventListener('click', handlers.onAllOff);
    document.getElementById('btn-seq-on')!.addEventListener('click', handlers.onSequentialOn);
    document.getElementById('btn-reset')!.addEventListener('click', handlers.onReset);

    // Orb controls
    this.btnOrbToggle.addEventListener('click', () => {
      const next = !this.btnOrbToggle.classList.contains('active');
      handlers.onOrbToggle(next);
    });

    this.swatches.forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.color || '#fff4e0';
        this.setOrbColorUI(hex);
        handlers.onOrbColor(hex);
      });
    });

    this.sliderOrbPower.addEventListener('input', () => {
      handlers.onOrbPower(parseFloat(this.sliderOrbPower.value));
    });

    // Weather controls
    this.sliderRain.addEventListener('input', () => {
      const v = parseFloat(this.sliderRain.value);
      this.valRain.textContent = `${Math.round(v * 100)}%`;
      handlers.onRainChange(v);
    });

    this.sliderFog.addEventListener('input', () => {
      const v = parseFloat(this.sliderFog.value);
      this.valFog.textContent = `${Math.round(v * 100)}%`;
      handlers.onFogChange(v);
    });

    // Background Music controls
    this.btnBgmToggle.addEventListener('click', handlers.onBgmToggle);
    this.sliderBgm.addEventListener('input', () => {
      const v = parseFloat(this.sliderBgm.value);
      this.valBgm.textContent = `${Math.round(v * 100)}%`;
      handlers.onBgmVolume(v);
    });

    // Camera mode
    this.btnCamPhoto.addEventListener('click', () => handlers.onCameraMode('photo'));
    this.btnCamCctv.addEventListener('click', () => handlers.onCameraMode('cctv'));

    // Demo
    this.btnDemo.addEventListener('click', handlers.onToggleDemo);

    // Panel collapse & audio mute
    document.getElementById('btn-collapse')!.addEventListener('click', () => this.setCollapsed(true));
    this.btnExpandFloat.addEventListener('click', () => this.setCollapsed(false));
    this.btnMute.addEventListener('click', handlers.onToggleMute);

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'h' || e.key === 'H') {
        this.setCollapsed(!this.collapsed);
      } else if (e.key === 'm' || e.key === 'M') {
        handlers.onToggleMute();
      } else if (e.key === ' ') {
        e.preventDefault();
        const next = !this.btnOrbToggle.classList.contains('active');
        handlers.onOrbToggle(next);
      } else if (e.key === 'r' || e.key === 'R') {
        handlers.onReset();
      }
    });
  }

  public syncMuteUI(muted: boolean): void {
    this.btnMute.textContent = muted ? '🔇' : '🔊';
    this.btnMute.title = muted ? '已静音 · 点击开启声音 (M)' : '声音已开启 · 点击静音 (M)';
  }

  public syncBgmUI(enabled: boolean, volume: number): void {
    this.btnBgmToggle.classList.toggle('active', enabled);
    this.btnBgmToggle.textContent = enabled ? '♪ 背景音乐' : '♪ 音乐已关';
    this.sliderBgm.value = String(volume);
    this.valBgm.textContent = enabled ? `${Math.round(volume * 100)}%` : '关';
  }

  public setBackendLabel(label: string): void {
    this.backendBadge.textContent = label;
  }

  public setFPS(fps: number): void {
    this.fpsCounter.textContent = `${Math.round(fps)} FPS`;
  }

  public setLightSlider(index: number, value: number): void {
    const slider = this.lightSliders[index];
    if (!slider) return;
    slider.value = String(value);
    this.updateLightVisual(index, value);
  }

  private updateLightVisual(index: number, value: number): void {
    this.lightVals[index].textContent = `${Math.round(value * 100)}%`;
    this.lightDots[index].style.opacity = value <= 0.02 ? '0.2' : String(Math.min(1, 0.4 + value * 0.6));
  }

  public syncOrbUI(orb: OrbState): void {
    this.btnOrbToggle.classList.toggle('active', orb.enabled);
    this.btnOrbToggle.textContent = orb.enabled ? '关闭光球' : '开启光球';
    this.sliderOrbPower.value = String(orb.power);
    this.setOrbColorUI(orb.colorHex);
  }

  private setOrbColorUI(hex: string): void {
    this.swatches.forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.color || '').toLowerCase() === hex.toLowerCase());
    });
  }

  public syncWeatherUI(weather: WeatherState): void {
    this.sliderRain.value = String(weather.rain);
    this.valRain.textContent = `${Math.round(weather.rain * 100)}%`;
    this.sliderFog.value = String(weather.fog);
    this.valFog.textContent = `${Math.round(weather.fog * 100)}%`;
  }

  public syncCameraModeUI(mode: CameraMode): void {
    this.btnCamPhoto.classList.toggle('active', mode === 'photo');
    this.btnCamCctv.classList.toggle('active', mode === 'cctv');
    this.cctvHud.classList.toggle('hidden', mode !== 'cctv');
  }

  public syncDemoButton(running: boolean): void {
    this.btnDemo.textContent = running ? '■ 停止演示' : '▶ 播放光影演示';
    this.btnDemo.classList.toggle('active', running);
  }

  public setCaption(text: string | null): void {
    if (!text) {
      this.demoCaption.classList.add('hidden');
      this.demoCaption.textContent = '';
    } else {
      this.demoCaption.textContent = text;
      this.demoCaption.classList.remove('hidden');
    }
  }

  public setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.panel.classList.toggle('hidden', collapsed);
    this.btnExpandFloat.classList.toggle('hidden', !collapsed);
  }

  public syncCctvBounds(rect: DOMRect): void {
    this.cctvHud.style.left = `${rect.left}px`;
    this.cctvHud.style.top = `${rect.top}px`;
    this.cctvHud.style.width = `${rect.width}px`;
    this.cctvHud.style.height = `${rect.height}px`;
  }

  public updateCctvClock(): void {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    this.cctvClock.textContent =
      `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
}
