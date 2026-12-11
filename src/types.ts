export type LampType = 'fluorescent' | 'incandescent' | 'sodium' | 'led';

export interface LightMeta {
  id: 'sign' | 'door' | 'fridge' | 'window' | 'sodium' | 'far_led';
  file: string;
  label: string;
  type: LampType;
  color_hex: string;
  default_intensity: number;
  uv: [number, number]; // [u, v] in image top-left coords (0..1)
  depth_norm: number;
  tint: [number, number, number];
}

export interface SceneMeta {
  width: number;
  height: number;
  aspect: number;
  camera: {
    focal_mm: number;
    height_m: number;
    near_m: number;
    far_m: number;
    focus_m: number;
  };
  lights: LightMeta[];
}

export type CameraMode = 'photo' | 'cctv';

export interface OrbState {
  enabled: boolean;
  u: number; // 0..1 (left..right)
  v: number; // 0..1 (bottom..top, Three.js UV convention)
  depthOffset: number; // meters in front of surface
  colorHex: string;
  power: number;
}

export interface WeatherState {
  rain: number; // 0..1.5
  fog: number; // 0..1.2
}
