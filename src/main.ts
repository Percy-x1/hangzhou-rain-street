import './style.css';
import * as THREE from 'three/webgpu';
import { StreetAudioEngine } from './audioEngine';
import { CaptureDirector } from './captureController';
import { AutoDemoDirector, LampPhysicsController } from './lampPhysics';
import {
  createRelightMaterial,
  depthNormToMetersJS,
  uvDepthToPos3DJS,
  type SceneTextures,
} from './relightMaterial';
import type { CameraMode, LightMeta, OrbState, SceneMeta, WeatherState } from './types';
import { ControlPanelUI } from './ui';

interface HitZone {
  id: LightMeta['id'];
  uMin: number;
  uMax: number;
  vImgMin: number; // image top = 0, bottom = 1
  vImgMax: number;
}

/** Exact physical fixture click hitboxes calibrated to Hangzhou base.jpeg */
const LAMP_HIT_ZONES: HitZone[] = [
  { id: 'sign', uMin: 0.175, uMax: 0.285, vImgMin: 0.235, vImgMax: 0.378 },
  { id: 'door', uMin: 0.305, uMax: 0.42, vImgMin: 0.385, vImgMax: 0.565 },
  { id: 'fridge', uMin: 0.475, uMax: 0.62, vImgMin: 0.495, vImgMax: 0.795 },
  { id: 'window', uMin: 0.312, uMax: 0.415, vImgMin: 0.122, vImgMax: 0.312 },
  { id: 'sodium', uMin: 0.705, uMax: 0.825, vImgMin: 0.135, vImgMax: 0.285 },
  { id: 'far_led', uMin: 0.82, uMax: 0.92, vImgMin: 0.365, vImgMax: 0.51 },
];

class DepthSampler {
  private data: Uint8ClampedArray;
  private width: number;
  private height: number;

  constructor(img: HTMLImageElement) {
    const c = document.createElement('canvas');
    this.width = 512;
    this.height = Math.round((512 * img.height) / img.width);
    c.width = this.width;
    c.height = this.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0, this.width, this.height);
    this.data = ctx.getImageData(0, 0, this.width, this.height).data;
  }

  /** Sample normalized depth [0..1] from Three.js UV (v=0 bottom, v=1 top) */
  public sample(u: number, v: number): number {
    const px = Math.max(0, Math.min(this.width - 1, Math.round(u * (this.width - 1))));
    const py = Math.max(0, Math.min(this.height - 1, Math.round((1 - v) * (this.height - 1))));
    return this.data[(py * this.width + px) * 4] / 255.0;
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

function makeTexture(img: HTMLImageElement, srgb: boolean): THREE.Texture {
  const tex = new THREE.Texture(img);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

async function bootstrap() {
  const loaderEl = document.getElementById('loader')!;
  const loaderFill = document.getElementById('loader-fill')!;
  const loaderStatus = document.getElementById('loader-status')!;

  const baseUrl = import.meta.env.BASE_URL;
  const metaRes = await fetch(`${baseUrl}assets/scene_meta.json`);
  const meta: SceneMeta = await metaRes.json();

  const urls = [
    { key: 'base', url: `${baseUrl}assets/base.png`, srgb: true },
    { key: 'normal', url: `${baseUrl}assets/normal.png`, srgb: false },
    { key: 'depth', url: `${baseUrl}assets/depth.png`, srgb: false },
    { key: 'wetMask', url: `${baseUrl}assets/wet_mask.png`, srgb: false },
    ...meta.lights.map((l) => ({ key: `light_${l.id}`, url: `${baseUrl}assets/light_${l.id}.png`, srgb: true })),
    ...meta.lights.map((l) => ({ key: `glow_${l.id}`, url: `${baseUrl}assets/glow_${l.id}.png`, srgb: true })),
  ];

  let loadedCount = 0;
  const loadedImages = new Map<string, HTMLImageElement>();

  await Promise.all(
    urls.map(async (item) => {
      const img = await loadImage(item.url);
      loadedImages.set(item.key, img);
      loadedCount += 1;
      const pct = Math.round((loadedCount / urls.length) * 100);
      loaderFill.style.width = `${pct}%`;
      loaderStatus.textContent = `${pct}% (${loadedCount}/${urls.length})`;
    })
  );

  const depthSampler = new DepthSampler(loadedImages.get('depth')!);

  const textures: SceneTextures = {
    base: makeTexture(loadedImages.get('base')!, true),
    normal: makeTexture(loadedImages.get('normal')!, false),
    depth: makeTexture(loadedImages.get('depth')!, false),
    wetMask: makeTexture(loadedImages.get('wetMask')!, false),
    lights: meta.lights.map((l) => makeTexture(loadedImages.get(`light_${l.id}`)!, true)),
    glows: meta.lights.map((l) => makeTexture(loadedImages.get(`glow_${l.id}`)!, true)),
  };

  // Initialize Three.js r181 WebGPURenderer (auto-falls back to WebGL2 if needed)
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  await renderer.init();

  const backendName = (renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const { material, uniforms } = createRelightMaterial(textures, meta);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  scene.add(quad);

  // Controllers & Audio
  const lampCtrl = new LampPhysicsController(meta.lights);
  const demoDirector = new AutoDemoDirector();
  const audio = new StreetAudioEngine();

  // Unlock audio seamlessly on the very first user gesture anywhere
  const unlockOnce = () => {
    audio.unlock();
  };
  window.addEventListener('pointerdown', unlockOnce, { passive: true });
  window.addEventListener('keydown', unlockOnce, { passive: true });

  const orbState: OrbState = {
    enabled: false,
    u: 0.36,
    v: 0.44,
    depthOffset: 0.65,
    colorHex: '#fff4dc',
    power: 1.3,
  };

  // Smooth spring-damped current orb coordinates so dragging feels weighted & cinematic
  const orbSmooth = {
    u: orbState.u,
    v: orbState.v,
    z: 3.4,
    color: new THREE.Color(orbState.colorHex),
    targetColor: new THREE.Color(orbState.colorHex),
    power: orbState.power,
  };

  const weatherState: WeatherState = {
    rain: 0.32,
    fog: 0.15,
  };

  let cameraMode: CameraMode = 'photo';

  const computeTargetOrbZ = (u: number, v: number, depthOffset: number): number => {
    const dNorm = depthSampler.sample(u, v);
    const surfaceZ = depthNormToMetersJS(dNorm);
    return Math.max(1.25, Math.min(26.0, surfaceZ - depthOffset));
  };

  const applyOrbUniforms = (dt: number, immediate = false) => {
    const targetZ = computeTargetOrbZ(orbState.u, orbState.v, orbState.depthOffset);
    orbSmooth.targetColor.set(orbState.colorHex);

    if (immediate) {
      orbSmooth.u = orbState.u;
      orbSmooth.v = orbState.v;
      orbSmooth.z = targetZ;
      orbSmooth.color.copy(orbSmooth.targetColor);
      orbSmooth.power = orbState.power;
    } else {
      const kPos = 1 - Math.exp(-Math.min(dt, 0.05) * 18.0);
      const kZ = 1 - Math.exp(-Math.min(dt, 0.05) * 12.0);
      const kCol = 1 - Math.exp(-Math.min(dt, 0.05) * 14.0);
      orbSmooth.u += (orbState.u - orbSmooth.u) * kPos;
      orbSmooth.v += (orbState.v - orbSmooth.v) * kPos;
      orbSmooth.z += (targetZ - orbSmooth.z) * kZ;
      orbSmooth.color.lerp(orbSmooth.targetColor, kCol);
      orbSmooth.power += (orbState.power - orbSmooth.power) * kCol;
    }

    const tanY = 12.0 / 35.0;
    const tanX = tanY * (16.0 / 9.0);
    const x = (orbSmooth.u * 2.0 - 1.0) * tanX * orbSmooth.z;
    const y = (orbSmooth.v * 2.0 - 1.0) * tanY * orbSmooth.z;

    uniforms.orbPos.value.set(x, y, -orbSmooth.z);
    uniforms.orbUV.value.set(orbSmooth.u, orbSmooth.v);
    uniforms.orbColor.value.copy(orbSmooth.color);
    uniforms.orbPower.value = orbSmooth.power;
    uniforms.orbEnabled.value = orbState.enabled ? 1.0 : 0.0;
    canvas.classList.toggle('orb-cursor', orbState.enabled);
  };

  void uvDepthToPos3DJS;

  const playLampSfx = (index: number, turningOn: boolean) => {
    const l = meta.lights[index];
    if (!l) return;
    audio.playLampToggle(l.type, turningOn, l.uv[0], l.id === 'far_led');
  };

  const toggleLampByIndex = (index: number) => {
    const lamp = lampCtrl.lamps[index];
    if (!lamp) return;
    stopDemoIfRunning();
    lampCtrl.cancelSequence();
    const turningOn = lamp.target <= 0.05;
    const nextVal = turningOn ? 1.0 : 0.0;
    lampCtrl.setTarget(index, nextVal);
    ui.setLightSlider(index, nextVal);
    playLampSfx(index, turningOn);
  };

  const hitTestLamp = (u: number, vImg: number): number => {
    for (const zone of LAMP_HIT_ZONES) {
      if (u >= zone.uMin && u <= zone.uMax && vImg >= zone.vImgMin && vImg <= zone.vImgMax) {
        return meta.lights.findIndex((l) => l.id === zone.id);
      }
    }
    return -1;
  };

  const stopDemoIfRunning = () => {
    if (demoDirector.running) {
      demoDirector.stop(demoCallbacks);
    }
  };

  const ui = new ControlPanelUI(meta.lights, {
    onLightChange: (idx, val) => {
      stopDemoIfRunning();
      lampCtrl.cancelSequence();
      const prevWasOff = lampCtrl.lamps[idx].target <= 0.02;
      const nowIsOff = val <= 0.02;
      lampCtrl.setTarget(idx, val);
      if (prevWasOff && !nowIsOff) playLampSfx(idx, true);
      else if (!prevWasOff && nowIsOff) playLampSfx(idx, false);
    },
    onAllOff: () => {
      stopDemoIfRunning();
      lampCtrl.allOff();
      for (let i = 0; i < meta.lights.length; i++) ui.setLightSlider(i, 0);
      audio.playLampToggle('sodium', false, 0.5, false);
    },
    onSequentialOn: () => {
      stopDemoIfRunning();
      lampCtrl.triggerSequentialIgnite((i, v) => ui.setLightSlider(i, v));
    },
    onReset: () => {
      stopDemoIfRunning();
      lampCtrl.resetAll();
      for (let i = 0; i < meta.lights.length; i++) ui.setLightSlider(i, 1.0);
      orbState.enabled = false;
      orbState.depthOffset = 0.65;
      orbState.colorHex = '#fff4dc';
      orbState.power = 1.3;
      weatherState.rain = 0.32;
      weatherState.fog = 0.15;
      if (cameraMode !== 'photo') {
        cameraMode = 'photo';
        audio.playCameraSwitch(false);
      }
      ui.syncOrbUI(orbState);
      ui.syncWeatherUI(weatherState);
      ui.syncCameraModeUI(cameraMode);
      applyOrbUniforms(0.016, true);
    },
    onOrbToggle: (enabled) => {
      stopDemoIfRunning();
      orbState.enabled = enabled;
      ui.syncOrbUI(orbState);
      applyOrbUniforms(0.016, true);
      audio.playLampToggle('incandescent', enabled, orbState.u, false);
    },
    onOrbColor: (hex) => {
      orbState.colorHex = hex;
      if (!orbState.enabled) {
        orbState.enabled = true;
        audio.playLampToggle('incandescent', true, orbState.u, false);
      }
      ui.syncOrbUI(orbState);
    },
    onOrbPower: (power) => {
      orbState.power = power;
    },
    onRainChange: (rain) => {
      stopDemoIfRunning();
      weatherState.rain = rain;
    },
    onFogChange: (fog) => {
      stopDemoIfRunning();
      weatherState.fog = fog;
    },
    onCameraMode: (mode) => {
      stopDemoIfRunning();
      if (cameraMode !== mode) {
        cameraMode = mode;
        ui.syncCameraModeUI(mode);
        audio.playCameraSwitch(mode === 'cctv');
      }
    },
    onToggleDemo: () => {
      audio.unlock();
      if (demoDirector.running) {
        demoDirector.stop(demoCallbacks);
      } else {
        demoDirector.start(demoCallbacks);
        ui.syncDemoButton(true);
      }
    },
    onToggleMute: () => {
      audio.unlock();
      audio.setMuted(!audio.muted);
      ui.syncMuteUI(audio.muted);
    },
    onBgmToggle: () => {
      audio.unlock();
      audio.setBgmEnabled(!audio.bgmEnabled);
      ui.syncBgmUI(audio.bgmEnabled, audio.bgmVolume);
    },
    onBgmVolume: (vol) => {
      audio.unlock();
      if (!audio.bgmEnabled && vol > 0.02) {
        audio.setBgmEnabled(true);
      }
      audio.setBgmVolume(vol);
      ui.syncBgmUI(audio.bgmEnabled, audio.bgmVolume);
    },
  });

  ui.setBackendLabel(backendName);
  ui.syncOrbUI(orbState);
  ui.syncWeatherUI(weatherState);
  ui.syncCameraModeUI(cameraMode);
  ui.syncMuteUI(audio.muted);
  ui.syncBgmUI(audio.bgmEnabled, audio.bgmVolume);
  applyOrbUniforms(0.016, true);

  const demoCallbacks = {
    setLight: (index: number, value: number) => {
      const prev = lampCtrl.lamps[index].target;
      lampCtrl.setTarget(index, value);
      ui.setLightSlider(index, value);
      if (prev > 0.05 && value <= 0.05) playLampSfx(index, false);
      else if (prev <= 0.05 && value > 0.05) playLampSfx(index, true);
    },
    igniteSequential: () => {
      lampCtrl.triggerSequentialIgnite((i, v) => ui.setLightSlider(i, v));
    },
    setOrb: (patch: Partial<OrbState>) => {
      Object.assign(orbState, patch);
      ui.syncOrbUI(orbState);
    },
    setWeather: (patch: Partial<WeatherState>) => {
      Object.assign(weatherState, patch);
      ui.syncWeatherUI(weatherState);
    },
    setCameraMode: (mode: CameraMode) => {
      if (cameraMode !== mode) {
        cameraMode = mode;
        ui.syncCameraModeUI(mode);
        audio.playCameraSwitch(mode === 'cctv');
      }
    },
    setCaption: (text: string | null) => ui.setCaption(text),
    onStop: () => ui.syncDemoButton(false),
  };

  // Interactive Pointer Handling:
  // - When Light Orb is OFF: hover over any of the 6 lights shows pointer cursor; click toggles that light + SFX!
  // - When Light Orb is ON: drag glides the 3D light orb smoothly; wheel adjusts depth; quick click on a lamp toggles it too if not dragging!
  let draggingOrb = false;
  let downX = 0;
  let downY = 0;
  let movedDist = 0;

  const getPointerCoords = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const u = Math.max(0.005, Math.min(0.995, (e.clientX - rect.left) / rect.width));
    const vImg = Math.max(0.005, Math.min(0.995, (e.clientY - rect.top) / rect.height));
    return { u, vImg, vThree: 1.0 - vImg };
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    audio.unlock();
    downX = e.clientX;
    downY = e.clientY;
    movedDist = 0;

    if (orbState.enabled) {
      stopDemoIfRunning();
      draggingOrb = true;
      canvas.setPointerCapture(e.pointerId);
      const { u, vThree } = getPointerCoords(e);
      orbState.u = u;
      orbState.v = vThree;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const { u, vImg, vThree } = getPointerCoords(e);

    if (draggingOrb && orbState.enabled) {
      movedDist += Math.hypot(e.clientX - downX, e.clientY - downY);
      downX = e.clientX;
      downY = e.clientY;
      orbState.u = u;
      orbState.v = vThree;
      return;
    }

    // Hover cursor feedback when over one of the 6 clickable Hangzhou lights
    if (!orbState.enabled) {
      const hitIdx = hitTestLamp(u, vImg);
      canvas.classList.toggle('lamp-cursor', hitIdx >= 0);
    } else {
      canvas.classList.remove('lamp-cursor');
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const { u, vImg } = getPointerCoords(e);
    const totalMove = movedDist + Math.hypot(e.clientX - downX, e.clientY - downY);

    if (draggingOrb) {
      draggingOrb = false;
      canvas.releasePointerCapture(e.pointerId);
    }

    // Direct click on any lamp in the photo toggles it ON/OFF with sound!
    if (!orbState.enabled && totalMove < 8) {
      const hitIdx = hitTestLamp(u, vImg);
      if (hitIdx >= 0) {
        toggleLampByIndex(hitIdx);
      }
    }
  });

  canvas.addEventListener('pointerleave', () => {
    canvas.classList.remove('lamp-cursor');
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!orbState.enabled) return;
      e.preventDefault();
      orbState.depthOffset = Math.max(-2.0, Math.min(5.5, orbState.depthOffset + e.deltaY * 0.0035));
    },
    { passive: false }
  );

  // Responsive exact 16:9 viewport fit
  const fitCanvas = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const targetAspect = meta.aspect;
    let cw = vw;
    let ch = vw / targetAspect;
    if (ch > vh) {
      ch = vh;
      cw = vh * targetAspect;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(Math.floor(cw), Math.floor(ch), true);
    ui.syncCctvBounds(canvas.getBoundingClientRect());
  };

  fitCanvas();
  window.addEventListener('resize', fitCanvas);

  loaderEl.classList.add('fade-out');
  setTimeout(() => loaderEl.remove(), 500);

  // Deterministic fixed-timestep capture mode (?capture=1) for 1080p 30fps video export
  const isCaptureMode = new URLSearchParams(window.location.search).get('capture') === '1';

  if (isCaptureMode) {
    loaderEl.remove();
    ui.setFPS(30);
    let captureTime = 0;

    const director = new CaptureDirector({
      canvas,
      lights: meta.lights,
      setLight: (index, value) => {
        lampCtrl.setTarget(index, value);
        ui.setLightSlider(index, value);
      },
      allOff: () => {
        lampCtrl.allOff();
        for (let i = 0; i < meta.lights.length; i++) ui.setLightSlider(i, 0);
      },
      igniteSequential: () => {
        lampCtrl.triggerSequentialIgnite((i, v) => ui.setLightSlider(i, v));
      },
      resetAll: () => {
        lampCtrl.resetAll();
        for (let i = 0; i < meta.lights.length; i++) ui.setLightSlider(i, 1.0);
        orbState.enabled = false;
        orbState.depthOffset = 0.65;
        orbState.colorHex = '#fff4dc';
        orbState.power = 1.3;
        cameraMode = 'photo';
        ui.syncOrbUI(orbState);
        ui.syncCameraModeUI(cameraMode);
        applyOrbUniforms(0.016, true);
      },
      setOrb: (patch) => {
        Object.assign(orbState, patch);
        ui.syncOrbUI(orbState);
      },
      setWeather: (patch) => {
        Object.assign(weatherState, patch);
        ui.syncWeatherUI(weatherState);
      },
      setCameraMode: (mode) => {
        cameraMode = mode;
        ui.syncCameraModeUI(mode);
      },
      setCaption: (text) => ui.setCaption(text),
    });

    const cctvClockEl = document.getElementById('cctv-clock');
    const win = window as unknown as {
      __captureReady?: boolean;
      __captureDuration?: number;
      __renderCaptureFrame?: (timeSec: number, dtSec: number) => void;
      __getAudioTimeline?: (fps: number) => unknown;
    };

    win.__captureDuration = director.duration;
    win.__renderCaptureFrame = (timeSec: number, dtSec: number) => {
      captureTime = timeSec;
      director.step(timeSec);
      lampCtrl.update(
        dtSec,
        (i, v) => ui.setLightSlider(i, v),
        (i) => director.logLampAudio(i, true, captureTime)
      );
      applyOrbUniforms(dtSec, false);

      uniforms.time.value = timeSec;
      uniforms.rain.value = weatherState.rain;
      uniforms.fog.value = weatherState.fog;
      uniforms.cctvMode.value = cameraMode === 'cctv' ? 1.0 : 0.0;

      for (let i = 0; i < lampCtrl.lamps.length; i++) {
        uniforms.lightK[i].value = lampCtrl.lamps[i].effectiveK;
        uniforms.lightTint[i].value.copy(lampCtrl.lamps[i].tint);
      }

      if (cctvClockEl) {
        const sec = Math.floor(42 + timeSec);
        const mm = 47 + Math.floor(sec / 60);
        const ss = sec % 60;
        cctvClockEl.textContent = `2026/12/11 23:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
      }

      renderer.render(scene, camera);
    };

    win.__getAudioTimeline = (fps: number) => director.exportAudioTimeline(fps);
    // Warm up first frame so shader pipeline compiles before capture starts
    win.__renderCaptureFrame(0, 1 / 30);
    win.__captureReady = true;
    return;
  }

  // Main render & audio update loop
  let prevTime = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let clockAccum = 0;

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dt = (now - prevTime) / 1000;
    prevTime = now;

    demoDirector.update(dt, demoCallbacks);
    lampCtrl.update(
      dt,
      (i, v) => ui.setLightSlider(i, v),
      (i) => playLampSfx(i, true)
    );

    applyOrbUniforms(dt, false);

    uniforms.time.value = now * 0.001;
    uniforms.rain.value = weatherState.rain;
    uniforms.fog.value = weatherState.fog;
    uniforms.cctvMode.value = cameraMode === 'cctv' ? 1.0 : 0.0;

    let activeHum = 0;
    for (let i = 0; i < lampCtrl.lamps.length; i++) {
      const k = lampCtrl.lamps[i].effectiveK;
      uniforms.lightK[i].value = k;
      uniforms.lightTint[i].value.copy(lampCtrl.lamps[i].tint);
      const t = lampCtrl.lamps[i].meta.type;
      if (t === 'fluorescent' || t === 'sodium') {
        activeHum += Math.min(1.2, k);
      }
    }

    audio.updateAmbience(
      weatherState.rain,
      activeHum,
      orbState.enabled,
      orbSmooth.u,
      orbSmooth.z,
      orbSmooth.power,
      cameraMode
    );

    renderer.render(scene, camera);

    fpsAccum += dt;
    fpsFrames += 1;
    if (fpsAccum >= 0.4) {
      ui.setFPS(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
    }

    clockAccum += dt;
    if (clockAccum >= 0.5) {
      ui.updateCctvClock();
      clockAccum = 0;
    }
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error(err);
  const status = document.getElementById('loader-status');
  if (status) {
    status.textContent = `加载失败: ${err instanceof Error ? err.message : String(err)}`;
  }
});
