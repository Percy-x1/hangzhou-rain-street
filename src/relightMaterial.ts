import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  normalize,
  pow,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { SceneMeta } from './types';

export interface SceneTextures {
  base: THREE.Texture;
  normal: THREE.Texture;
  depth: THREE.Texture;
  wetMask: THREE.Texture;
  lights: THREE.Texture[]; // 6 textures
  glows: THREE.Texture[]; // 6 blurred glow textures
}

export interface RelightUniforms {
  time: ReturnType<typeof uniform<number>>;
  rain: ReturnType<typeof uniform<number>>;
  fog: ReturnType<typeof uniform<number>>;
  cctvMode: ReturnType<typeof uniform<number>>;
  orbEnabled: ReturnType<typeof uniform<number>>;
  orbPos: ReturnType<typeof uniform<THREE.Vector3>>;
  orbUV: ReturnType<typeof uniform<THREE.Vector2>>;
  orbColor: ReturnType<typeof uniform<THREE.Color>>;
  orbPower: ReturnType<typeof uniform<number>>;
  lightK: Array<ReturnType<typeof uniform<number>>>;
  lightTint: Array<ReturnType<typeof uniform<THREE.Vector3>>>;
  lightPos3D: Array<ReturnType<typeof uniform<THREE.Vector3>>>;
  lightBaseColor: Array<ReturnType<typeof uniform<THREE.Vector3>>>;
}

const TAN_HALF_FOV_Y = 12.0 / 35.0; // 35mm full-frame vertical half-FOV tan (~0.342857)
const TAN_HALF_FOV_X = TAN_HALF_FOV_Y * (16.0 / 9.0); // ~0.609524

/** Convert normalized depth (1=near, 0=far) to approximate meters matching Hangzhou street landmarks */
export function depthNormToMetersJS(d: number): number {
  const clamped = Math.max(d, 0.1);
  return Math.min(55.0, Math.max(1.6, 6.2 / clamped - 4.3));
}

/** Reconstruct 3D camera-space position (x right, y up, -z forward) from Three.js UV (v=0 bottom, v=1 top) */
export function uvDepthToPos3DJS(u: number, v: number, depthNorm: number): THREE.Vector3 {
  const z = depthNormToMetersJS(depthNorm);
  const x = (u * 2.0 - 1.0) * TAN_HALF_FOV_X * z;
  const y = (v * 2.0 - 1.0) * TAN_HALF_FOV_Y * z;
  return new THREE.Vector3(x, y, -z);
}

export function createRelightMaterial(
  textures: SceneTextures,
  meta: SceneMeta
): { material: THREE.MeshBasicNodeMaterial; uniforms: RelightUniforms } {
  const uTime = uniform(0.0);
  const uRain = uniform(0.32);
  const uFog = uniform(0.15);
  const uCctvMode = uniform(0.0);

  const uOrbEnabled = uniform(0.0);
  const uOrbPos = uniform(new THREE.Vector3(-1.2, 0.4, -3.5));
  const uOrbUV = uniform(new THREE.Vector2(0.35, 0.55));
  const uOrbColor = uniform(new THREE.Color('#fff4dc'));
  const uOrbPower = uniform(1.3);

  const lightK = meta.lights.map((l) => uniform(l.default_intensity));
  const lightTint = meta.lights.map(() => uniform(new THREE.Vector3(1, 1, 1)));
  const lightPos3D = meta.lights.map((l) => {
    const pos = uvDepthToPos3DJS(l.uv[0], 1.0 - l.uv[1], l.depth_norm);
    return uniform(pos);
  });
  const lightBaseColor = meta.lights.map((l) => {
    const c = new THREE.Color(l.color_hex);
    return uniform(new THREE.Vector3(c.r, c.g, c.b));
  });

  // Depth [0..1] -> meters
  const depthToZ = Fn(([d]: [ReturnType<typeof float>]) => {
    return clamp(float(6.2).div(max(d, float(0.1))).sub(4.3), float(1.6), float(55.0));
  });

  // UV + Z -> 3D camera-space point
  const uvZToPos = Fn(([pUV, z]: [ReturnType<typeof vec2>, ReturnType<typeof float>]) => {
    const x = pUV.x.mul(2.0).sub(1.0).mul(TAN_HALF_FOV_X).mul(z);
    const y = pUV.y.mul(2.0).sub(1.0).mul(TAN_HALF_FOV_Y).mul(z);
    return vec3(x, y, z.negate());
  });

  // Fast deterministic 2D -> 1D hash
  const hash12 = Fn(([p]: [ReturnType<typeof vec2>]) => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
    const d = dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33));
    return fract(p3.x.add(p3.y).mul(p3.z.add(d)));
  });

  // Interleaved Gradient Noise (eliminates raymarch shadow banding cleanly)
  const ign = Fn(([pixelPos]: [ReturnType<typeof vec2>]) => {
    return fract(float(52.9829189).mul(fract(dot(pixelPos, vec2(0.06711056, 0.00583715)))));
  });

  // Puddle concentric raindrop ripples + micro splash impact intensity in world ground XZ
  const puddleRipples = Fn(([worldXZ, t]: [ReturnType<typeof vec2>, ReturnType<typeof float>]) => {
    const grad = vec2(0.0).toVar();
    const splash = float(0.0).toVar();

    Loop(2, ({ i }) => {
      const fi = float(i);
      const scale = mix(float(2.3), float(3.8), fi);
      const p = worldXZ.mul(scale).add(vec2(fi.mul(17.3), fi.mul(9.7)));
      const cell = floor(p);
      const local = fract(p);

      const rnd1 = hash12(cell);
      const rnd2 = hash12(cell.add(vec2(19.1, 47.3)));
      const center = vec2(0.2, 0.2).add(vec2(rnd1, rnd2).mul(0.6));

      const speed = float(1.15).add(rnd1.mul(0.65));
      const life = fract(t.mul(speed).add(rnd2.mul(6.28)));

      const delta = local.sub(center);
      const dist = length(delta);
      const maxR = float(0.45).mul(life);

      const ringDist = dist.sub(maxR);
      const wave = sin(ringDist.mul(46.0)).mul(exp(ringDist.mul(ringDist).mul(-140.0)));
      const fade = float(1.0).sub(life).mul(smoothstep(float(0.0), float(0.07), life));
      const mask = smoothstep(float(0.48), float(0.1), dist);

      const dir = delta.div(max(dist, float(0.005)));
      grad.addAssign(dir.mul(wave).mul(fade).mul(mask));

      // Tiny bright droplet splash crown right when life is ~0..0.11
      const splashTime = smoothstep(float(0.0), float(0.03), life).mul(smoothstep(float(0.12), float(0.04), life));
      const splashSpot = exp(dist.mul(dist).negate().mul(160.0));
      splash.addAssign(splashTime.mul(splashSpot));
    });

    return vec3(grad.x, grad.y, splash);
  });

  // Henyey-Greenstein phase function
  const hgPhase = Fn(([cosTheta, g]: [ReturnType<typeof float>, ReturnType<typeof float>]) => {
    const g2 = g.mul(g);
    const denom = max(float(1.0).add(g2).sub(g.mul(2.0).mul(cosTheta)), float(0.04));
    return float(1.0).sub(g2).div(float(12.56637).mul(pow(denom, float(1.5))));
  });

  // Main fragment shader
  const colorNode = Fn(() => {
    const rawUV = uv();

    // 1. Camera UV transform (CCTV barrel distortion + 640x360 pixelation)
    const centered = rawUV.sub(0.5);
    const r2 = dot(centered, centered);
    const barrelUV = centered.mul(float(0.95).add(r2.mul(0.22))).add(0.5);
    const cctvUV = floor(barrelUV.mul(vec2(640.0, 360.0))).add(0.5).div(vec2(640.0, 360.0));
    const baseUV = mix(rawUV, cctvUV, uCctvMode);

    const inBounds = smoothstep(float(0.0), float(0.004), baseUV.x)
      .mul(smoothstep(float(1.0), float(0.996), baseUV.x))
      .mul(smoothstep(float(0.0), float(0.004), baseUV.y))
      .mul(smoothstep(float(1.0), float(0.996), baseUV.y));

    // 2. Geometry & Wet Road Mask
    const depthNorm = texture(textures.depth, baseUV).r;
    const zScene = depthToZ(depthNorm);
    const pos3D = uvZToPos(baseUV, zScene);
    const isGeometry = smoothstep(float(0.03), float(0.06), depthNorm);

    const normalRaw = texture(textures.normal, baseUV).rgb;
    const N0 = normalize(normalRaw.mul(2.0).sub(1.0));
    const wetMask = texture(textures.wetMask, baseUV).r;

    // 3. Puddle Ripples & Micro-Splashes on wet asphalt
    const rippleData = puddleRipples(vec2(pos3D.x, pos3D.z.negate()), uTime);
    const rippleGrad = vec2(rippleData.x, rippleData.y);
    const splashCrown = rippleData.z;
    const rippleStrength = wetMask.mul(min(uRain, float(1.3)));
    const sampleUV = clamp(baseUV.add(rippleGrad.mul(rippleStrength).mul(0.0028)), vec2(0.001), vec2(0.999));
    const N = normalize(N0.add(vec3(rippleGrad.x, float(0.0), rippleGrad.y).mul(rippleStrength).mul(0.32)));

    // 4. Exact Lossless 6-Light Layer Composition
    const P = texture(textures.base, sampleUV).rgb;

    const dimDelta = vec3(0.0).toVar();
    const boostDelta = vec3(0.0).toVar();
    const fogGlowAcc = vec3(0.0).toVar();
    const activeLightTotal = float(0.0).toVar();

    for (let i = 0; i < 6; i++) {
      const L = texture(textures.lights[i], sampleUV).rgb;
      const eff = lightTint[i].mul(lightK[i]);
      const deltaFactor = eff.sub(vec3(1.0));

      dimDelta.addAssign(min(deltaFactor, vec3(0.0)).mul(L));
      boostDelta.addAssign(max(deltaFactor, vec3(0.0)).mul(L));

      const G = texture(textures.glows[i], baseUV).rgb;
      fogGlowAcc.addAssign(G.mul(eff));
      activeLightTotal.addAssign(lightK[i]);
    }

    const D = max(P.add(dimDelta), vec3(0.0));

    // Reversible Reinhard forward transform (K = 0.97)
    const K = float(0.97);
    const H = D.div(max(vec3(1.0).sub(D.mul(K)), vec3(0.025))).toVar();
    H.addAssign(boostDelta.mul(1.35));

    // Subtle shimmering puddle splash glints lit by active street reflections
    If(uRain.greaterThan(0.05), () => {
      const splashLit = D.mul(splashCrown).mul(wetMask).mul(min(uRain, float(1.3))).mul(0.85);
      H.addAssign(splashLit);
    });

    // 5. Upgraded 3D Interactive Light Orb (1:1 Scenario-grade white-hot core, 24-step IGN contact shadows,
    //    GGX wet roughness 0.09 + dramatic stretched wet-road reflection column)
    If(uOrbEnabled.greaterThan(0.5), () => {
      const toLight = uOrbPos.sub(pos3D);
      const dist = length(toLight);
      const Ldir = toLight.div(max(dist, float(0.03)));

      // 24-step depth-map contact shadow with Interleaved Gradient Noise jitter (silky, zero banding)
      const shadowOcc = float(0.0).toVar();
      const maxTrace = min(dist.sub(0.1), float(4.2));
      const jitter = ign(rawUV.mul(vec2(2048.0, 1152.0)));

      If(maxTrace.greaterThan(0.04).and(isGeometry.greaterThan(0.1)), () => {
        const stepSize = maxTrace.div(24.0);
        const rayOrigin = pos3D.add(N.mul(0.055)).add(Ldir.mul(0.04));

        Loop(24, ({ i }) => {
          const tStep = float(i).add(jitter).mul(stepSize);
          const marchP = rayOrigin.add(Ldir.mul(tStep));
          const mz = marchP.z.negate();

          const su = marchP.x.div(max(mz.mul(TAN_HALF_FOV_X), float(0.01))).mul(0.5).add(0.5);
          const sv = marchP.y.div(max(mz.mul(TAN_HALF_FOV_Y), float(0.01))).mul(0.5).add(0.5);

          const inside = su.greaterThan(0.003).and(su.lessThan(0.997)).and(sv.greaterThan(0.003)).and(sv.lessThan(0.997));
          If(inside, () => {
            const sampleD = texture(textures.depth, vec2(su, sv)).r;
            const hitZ = depthToZ(sampleD);
            const zDiff = mz.sub(hitZ);
            // Distance-adaptive thickness prevents false self-occlusion while sharpening contact shadows
            const nearBias = float(0.055).add(tStep.mul(0.018));
            const maxThick = float(0.85).add(tStep.mul(0.22));
            const hit = smoothstep(nearBias, nearBias.add(0.14), zDiff)
              .mul(smoothstep(maxThick, maxThick.mul(0.42), zDiff))
              .mul(smoothstep(float(0.04), float(0.08), sampleD));
            // Slightly softer shadow further from contact point (natural penumbra)
            const penumbra = mix(float(1.0), float(0.72), clamp(tStep.div(max(maxTrace, float(0.2))), float(0.0), float(1.0)));
            shadowOcc.assign(max(shadowOcc, hit.mul(penumbra)));
          });
        });
      });

      const shadowFactor = float(1.0).sub(shadowOcc.mul(0.88));

      // Surface albedo estimate (rich texture response on plaster, shutters, wood, crate, plants, wet road)
      const baseLuma = dot(P, vec3(0.2126, 0.7152, 0.0722));
      const delitColor = P.div(max(baseLuma, float(0.18)));
      const albedo = clamp(mix(P.mul(1.35), delitColor.mul(0.26), float(0.32)).add(vec3(0.06, 0.058, 0.055)), vec3(0.03), vec3(0.78));

      const V = normalize(pos3D.negate());
      const Half = normalize(Ldir.add(V));

      const rawNdotL = dot(N, Ldir);
      const NdotL = max(rawNdotL, float(0.0));
      // Subtle diffuse wrap for organic architecture/curbs/foliage
      const wrapNdotL = clamp(rawNdotL.add(0.1).div(1.1), float(0.0), float(1.0));
      const NdotV = max(dot(N, V), float(0.04));
      const NdotH = max(dot(N, Half), float(0.0));
      const VdotH = max(dot(V, Half), float(0.0));

      // GGX Specular (wet road roughness = 0.09, facade/shutters = 0.42)
      const roughness = mix(float(0.42), float(0.09), wetMask);
      const a = roughness.mul(roughness);
      const a2 = a.mul(a);
      const dDenom = NdotH.mul(NdotH).mul(a2.sub(1.0)).add(1.0);
      const D_ggx = a2.div(max(float(3.14159).mul(dDenom).mul(dDenom), float(0.0004)));

      const F0 = mix(float(0.045), float(0.14), wetMask);
      const F = F0.add(float(1.0).sub(F0).mul(pow(float(1.0).sub(VdotH), float(5.0))));
      const kG = roughness.add(1.0).mul(roughness.add(1.0)).div(8.0);
      const G1V = NdotV.div(NdotV.mul(float(1.0).sub(kG)).add(kG));
      const G1L = NdotL.div(NdotL.mul(float(1.0).sub(kG)).add(kG));
      const spec = D_ggx.mul(F).mul(G1V).mul(G1L).div(max(float(4.0).mul(NdotV).mul(max(NdotL, float(0.02))), float(0.01)));

      // Long shimmering vertical wet-road reflection column (1:1 with Scenario's wet cobblestone streak)
      const wetRippleMod = float(0.72).add(float(0.48).mul(clamp(baseLuma.mul(3.0).add(abs(rippleGrad.x).mul(2.5)), float(0.0), float(1.0))));
      const anisoH = normalize(vec3(Half.x.mul(3.1), Half.y.mul(0.22), Half.z));
      const anisoDot = max(dot(N, anisoH), float(0.0));
      const wetColumn = pow(anisoDot, float(26.0))
        .mul(wetMask)
        .mul(wetRippleMod)
        .mul(smoothstep(float(-0.08), float(0.18), Ldir.y))
        .mul(1.45);

      // Direct screen-aligned wet mirror reflection stretching toward the camera below the orb
      const horizAlign = abs(baseUV.x.sub(uOrbUV.x)).mul(16.0 / 9.0);
      const belowOrb = smoothstep(uOrbUV.y.add(0.02), uOrbUV.y.sub(0.05), baseUV.y);
      const vertDist = max(uOrbUV.y.sub(baseUV.y), float(0.0));
      const mirrorWidth = float(0.035).add(vertDist.mul(0.18));
      const wetMirrorStreak = exp(horizAlign.mul(horizAlign).negate().div(max(mirrorWidth.mul(mirrorWidth), float(0.0005))))
        .mul(exp(vertDist.negate().mul(2.8)))
        .mul(belowOrb)
        .mul(wetMask)
        .mul(wetRippleMod)
        .mul(0.55);

      // Natural physically calibrated falloff
      const atten = uOrbPower.mul(14.5).div(dist.mul(dist).add(0.48));
      const diffuse = albedo.mul(wrapNdotL).div(3.14159).mul(1.55);
      const specTotal = vec3(spec.mul(0.75).add(wetColumn));

      const orbSurface = uOrbColor
        .mul(diffuse.add(specTotal).mul(atten).add(vec3(wetMirrorStreak.mul(uOrbPower))))
        .mul(shadowFactor)
        .mul(isGeometry);
      H.addAssign(orbSurface);

      // Visible Glowing 3D Light Orb Sphere: blazing incandescent white-hot core + smooth dual-tier radial bloom
      const orbZ = uOrbPos.z.negate();
      const aspectDelta = baseUV.sub(uOrbUV).mul(vec2(16.0 / 9.0, 1.0));
      const orbScreenDist = length(aspectDelta);
      // Physical 3D sphere (~9cm radius) projected with perspective scaling
      const orbAngularR = clamp(float(0.095).div(max(orbZ, float(1.1))), float(0.011), float(0.042));
      const orbVis = smoothstep(orbZ.sub(0.24), orbZ.add(0.08), zScene);

      // Crisp luminous solid white-hot spherical core
      const coreDisk = smoothstep(orbAngularR.mul(1.18), orbAngularR.mul(0.32), orbScreenDist);
      const coreHot = mix(uOrbColor, vec3(1.0, 1.0, 1.0), float(0.86)).mul(coreDisk).mul(22.0);
      // Smooth inner colored bloom + wide soft atmospheric halo (clean radial gradient, zero harsh spikes)
      const innerAura = uOrbColor.mul(exp(orbScreenDist.negate().div(max(orbAngularR.mul(1.75), float(0.008))))).mul(2.6);
      const outerHalo = uOrbColor.mul(exp(orbScreenDist.negate().mul(10.5))).mul(0.45);

      H.addAssign(coreHot.add(innerAura).add(outerHalo).mul(uOrbPower).mul(orbVis));
    });

    // 6. Upgraded High-Speed Photorealistic 8-Layer Depth-Occluded Backlit Rain
    //    - Real terminal velocity (~9.2 m/s) scaled accurately by perspective depth
    //    - 1/50s shutter streak length (~17-19 cm in world space)
    //    - Subtle ~5.5 deg diagonal slant (top-left -> bottom-right)
    //    - Razor-sharp 1px needles at 6m focus, energy-conserving bokeh defocus near/far
    //    - Henyey-Greenstein phase function backlighting so ONLY backlit drops sparkle
    If(uRain.greaterThan(0.005), () => {
      const rainAcc = vec3(0.0).toVar();

      Loop(8, ({ i }) => {
        const fi = float(i);
        // 8 depth planes spanning 2.4m .. 25.0m logarithmically
        const layerZ = float(2.4).mul(pow(float(1.39), fi));

        // Depth occlusion: hide rain behind closer foreground eaves, signboard, poles
        const notOccluded = smoothstep(layerZ.sub(0.3), layerZ.add(0.45), zScene);

        // Circle-of-confusion defocus away from 6.0m camera focus distance
        const coc = clamp(abs(layerZ.sub(6.0)).div(layerZ), float(0.0), float(1.5));

        // Top-left -> bottom-right slight wind slant (~5.5 deg)
        const slantUV = vec2(baseUV.x.add(baseUV.y.mul(0.092)), baseUV.y);

        // Perspective-consistent world cell size (~11cm wide x ~60cm tall)
        const colDensity = float(18.5).mul(layerZ);
        const rowDensity = float(1.18).mul(layerZ);

        // Column index + per-column random vertical phase & slight speed variance (breaks grid rows completely!)
        const colCoord = slantUV.x.mul(colDensity).add(fi.mul(23.17));
        const colIdx = floor(colCoord);
        const colLocalX = fract(colCoord);
        const colSeed = hash12(vec2(colIdx, fi.mul(19.31)));
        const colSpeedVar = float(0.86).add(colSeed.mul(0.28));

        // Physically fast fall speed: ~9.2 m/s -> ~15.8 cells/sec across all depths!
        const fallSpeed = float(15.8).mul(colSpeedVar);
        const rowCoord = slantUV.y.mul(rowDensity).add(uTime.mul(fallSpeed)).add(colSeed.mul(17.9));
        const rowIdx = floor(rowCoord);
        const localY = fract(rowCoord);

        const cellId = vec2(colIdx, rowIdx);
        const rExist = hash12(cellId.add(vec2(fi.mul(37.1), fi.mul(11.7))));
        const rJitter = hash12(cellId.add(vec2(fi.mul(13.3).add(7.2), fi.mul(53.9))));
        const rLen = hash12(cellId.add(vec2(fi.mul(29.7), fi.mul(43.1))));

        // Density probability driven smoothly by uRain
        const spawnProb = clamp(uRain.mul(0.48), float(0.0), float(0.86));
        const exists = smoothstep(spawnProb, spawnProb.sub(0.03), rExist);

        // True screen-pixel width with energy-conserving DoF defocus!
        const dropX = float(0.15).add(rJitter.mul(0.7));
        const pxDistX = abs(colLocalX.sub(dropX)).mul(float(2048.0).div(colDensity));
        const focusRadiusPx = float(0.68);
        const blurPx = coc.mul(3.6);
        const halfWidthPx = focusRadiusPx.add(blurPx);
        const streakX = smoothstep(halfWidthPx, halfWidthPx.mul(0.12), pxDistX);

        // Energy conservation: defocused drops get wider AND proportionally fainter
        const energyConserv = pow(focusRadiusPx.div(halfWidthPx), float(1.15));

        // Physical 1/50s shutter length (~17-19cm inside 60cm cell => ~0.28..0.38 cell height)
        // Tapered drop profile: crisp bright leading head at bottom (localY ~ 0), fading motion tail upward
        const streakLen = float(0.27).add(rLen.mul(0.13));
        const tailT = clamp(localY.div(streakLen), float(0.0), float(1.0));
        const streakY = smoothstep(float(0.0), float(0.045), localY)
          .mul(smoothstep(streakLen, streakLen.mul(0.28), localY))
          .mul(float(1.0).sub(tailT.mul(0.55)));

        const glintVar = float(0.55).add(rJitter.mul(0.65));
        const streakMask = exists.mul(streakX).mul(streakY).mul(energyConserv).mul(glintVar).mul(notOccluded);

        // 3D position on this rain plane for Henyey-Greenstein phase-function backlighting
        const rainP = uvZToPos(baseUV, layerZ);
        const viewDir = normalize(rainP.negate());
        // Very dim night-sky scatter so dark unlit pockets remain clean; active lamps ignite backlit streaks!
        const rainLight = vec3(0.004, 0.005, 0.008).toVar();

        for (let li = 0; li < 6; li++) {
          const toL = lightPos3D[li].sub(rainP);
          const dL = length(toL);
          const dirL = toL.div(max(dL, float(0.18)));
          const cosTheta = dot(dirL, viewDir.negate());
          const phase = hgPhase(cosTheta, float(0.74));
          const falloff = float(22.0).div(dL.mul(dL).add(0.9));
          rainLight.addAssign(lightBaseColor[li].mul(lightTint[li]).mul(lightK[li]).mul(phase).mul(falloff));
        }

        // Backlight rain intensely around the active 3D Light Orb
        If(uOrbEnabled.greaterThan(0.5), () => {
          const toOrb = uOrbPos.sub(rainP);
          const dO = length(toOrb);
          const dirO = toOrb.div(max(dO, float(0.18)));
          const cosO = dot(dirO, viewDir.negate());
          const phaseO = hgPhase(cosO, float(0.74));
          const fallO = float(26.0).div(dO.mul(dO).add(0.65));
          rainLight.addAssign(uOrbColor.mul(uOrbPower).mul(phaseO).mul(fallO));
        });

        rainAcc.addAssign(rainLight.mul(streakMask));
      });

      H.addAssign(rainAcc.mul(min(uRain, float(1.5))).mul(0.95));
    });

    // 7. Distance-dependent Fog + Per-Light Volumetric Glow
    If(uFog.greaterThan(0.005), () => {
      const fogDist = max(zScene.sub(2.4), float(0.0));
      const fogFactor = float(1.0).sub(exp(fogDist.negate().mul(uFog).mul(0.038)));
      const nightAir = vec3(0.022, 0.026, 0.034).mul(float(0.4).add(activeLightTotal.mul(0.11)));
      H.assign(mix(H, nightAir, clamp(fogFactor.mul(0.8), float(0.0), float(0.84))));
      H.addAssign(fogGlowAcc.mul(uFog).mul(0.56));
    });

    // 8. Inverse Reversible Reinhard back to Display Linear [0..1]
    const C = H.div(vec3(1.0).add(H.mul(K))).toVar();

    // 9. Camera Post-Processing: Photo Mode vs. Hangzhou CCTV Mode
    If(uCctvMode.lessThan(0.5), () => {
      // Thresholded subtle highlight glow for hot HDR lamps & white-hot orb
      const luma = dot(C, vec3(0.2126, 0.7152, 0.0722));
      const bloomAmt = smoothstep(float(0.78), float(1.0), luma).mul(0.11);
      C.addAssign(C.mul(bloomAmt));

      // Linear-space sensor noise: shot noise (sqrt(signal)) + read noise
      const n1 = hash12(rawUV.mul(vec2(1920.0, 1080.0)).add(fract(uTime.mul(13.7)).mul(173.0))).sub(0.5);
      const shotNoise = sqrt(max(C, vec3(0.0))).mul(n1).mul(0.011);
      const readNoise = vec3(n1.mul(0.0014));
      C.assign(max(C.add(shotNoise).add(readNoise), vec3(0.0)));

      // Gentle 35mm lens vignette
      const vig = float(1.0).sub(r2.mul(0.13));
      C.mulAssign(vig);
    }).Else(() => {
      // CCTV Mode: 640x360, low saturation greenish-gray, 15fps gritty noise, scanlines, barrel vignette
      const luma = dot(C, vec3(0.299, 0.587, 0.114));
      const desat = mix(C, vec3(luma.mul(0.92), luma.mul(1.04), luma.mul(0.93)), float(0.74));
      const graded = clamp(desat.sub(0.015).mul(1.14).add(0.012), vec3(0.0), vec3(1.0));

      const scanline = float(0.91).add(float(0.09).mul(sin(baseUV.y.mul(360.0 * 3.14159))));
      const rollPos = fract(uTime.mul(0.12));
      const rollBar = float(1.0).add(exp(abs(baseUV.y.sub(rollPos)).negate().mul(28.0)).mul(0.08));

      const qTime = floor(uTime.mul(15.0));
      const grain = hash12(floor(baseUV.mul(vec2(640.0, 360.0))).add(qTime.mul(19.3))).sub(0.5).mul(0.055);

      const cctvVig = float(1.0).sub(r2.mul(0.45));
      C.assign(clamp(graded.mul(scanline).mul(rollBar).add(grain).mul(cctvVig).mul(inBounds), vec3(0.0), vec3(1.0)));
    });

    return C;
  });

  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = colorNode();

  return {
    material,
    uniforms: {
      time: uTime,
      rain: uRain,
      fog: uFog,
      cctvMode: uCctvMode,
      orbEnabled: uOrbEnabled,
      orbPos: uOrbPos,
      orbUV: uOrbUV,
      orbColor: uOrbColor,
      orbPower: uOrbPower,
      lightK,
      lightTint,
      lightPos3D,
      lightBaseColor,
    },
  };
}
