# 杭州城雨后街道商铺 · Gemini (Nano Banana 3) 完整生图 Prompt 清单

> **存放路径**：将生成的 9 张图片（建议 16:9、2K 分辨率，如 `2720×1530`）保存到：
> `/Users/daxiang/.gemini/antigravity/scratch/hangzhou-rain-street/raw_assets/`

## 关键操作原则（防漂移、保对齐）

1. **先定主图**：用「主图 Prompt」生成 `base.png`，确认 6 盏灯位置清晰、招牌中文「片儿川」无乱码、画面无人无行驶车辆、路面湿滑反光明显后再继续。
2. **务必单轮分支，切勿连续追问**：生成第 1~8 张派生图时，**每一张都要回到主图那一条回复重新分支（或新开对话重新上传同一张 `base.png`）**，绝对不要在前一张熄灯图基础上继续编辑，否则构图和曝光漂移会逐轮累积。
3. **保持分辨率和画幅完全一致**：全部选择 `16:9` 与主图相同的分辨率（例如 `2K`）。
4. **远端 LED 街灯避坑**：如果第 6 张图里远处白色 LED 灯芯反复提示都关不掉，只要它周围的光晕和地面反光已经消失即可保存，后续会在 Python 预处理脚本中压暗灯芯。

---

## 文件命名对照表

| 序号 | 文件名 | 对应内容 |
|---|---|---|
| 0 | `base.png` | 全灯开启的主图 |
| 1 | `off_1_sign.png` | 仅关闭「片儿川」招牌灯箱 |
| 2 | `off_2_door.png` | 仅关闭檐下门口暖黄白炽灯 |
| 3 | `off_3_fridge.png` | 仅关闭侧墙两台冷白饮品冰柜 |
| 4 | `off_4_window.png` | 仅关闭二楼老木窗暖光 |
| 5 | `off_5_sodium.png` | 仅关闭梧桐树旁暖橙钠灯路灯 |
| 6 | `off_6_far_led.png` | 仅关闭巷道深处远端白光街灯 |
| 7 | `normal.png` | 相机空间法线贴图（Normal Map） |
| 8 | `depth.png` | 线性米制深度图（Metric Depth Map） |

---

## 0. 主图 Prompt（保存为 `base.png`）

```text
A photorealistic candid 35mm documentary night photograph of an authentic old Hangzhou residential-over-shop neighborhood street corner just after rain (like Hai'er Lane or Damanong in Hangzhou, China), 16:9 widescreen.

Camera & Composition:
- Low street-level viewpoint, camera height 0.86 meters above ground, 35mm focal length, looking slightly diagonally past a weathered two-story corner shopfront on the left-foreground down a narrow wet cracked asphalt street receding into a vanishing point on the right-center distance.
- Completely empty of people, pedestrians, and moving cars. Quiet late-night post-rain atmosphere.

Architecture & Old Hangzhou Details (authentic 1990s-2000s Chinese neighborhood realism, NOT cyberpunk, NOT Japanese/Tokyo):
- Left & center-left foreground: a weathered two-story old Hangzhou concrete and off-white stucco corner building with subtle rainwater stains, dark gray tiled eaves, two closed weathered corrugated metal roll-up shutters on the left ground floor, and a narrow dark wooden-framed glass entrance door at the corner. Beside the concrete entrance steps sit a blue plastic delivery crate and several small damp potted plants.
- Along the right-facing side wall of the corner building (center-left midground): two tall glass-door convenience beverage display coolers standing side by side, packed inside with rows of colorful bottled teas and drinks.
- Right half of frame: wet dark cracked asphalt street with shallow rain puddles, damp granite street curbs, scattered wet fallen French sycamore (plane tree) leaves on the pavement, concrete utility poles with dense overhead black power wires, dark damp sycamore tree branches hanging into the upper right edge, receding old low-rise Hangzhou storefronts, and a parked rain-covered electric scooter far down the dark alley.

Exactly 6 clearly separated, distinct light sources:
1. A protruding rectangular vintage illuminated lightbox signboard mounted at the building corner above the shutters, glowing warm red-and-cream with crisp, legible simplified Chinese characters "片儿川" (clean Chinese typography, no gibberish).
2. A single bare warm-amber tungsten incandescent bulb hanging under the concrete eave directly above the corner wooden entrance door, casting a cozy golden pool of light onto the door, concrete steps, blue plastic crate, and potted plants.
3. The two side-by-side glass-front beverage coolers against the side wall, glowing brightly from within with crisp cool-white fluorescent light that casts a strong cool-white reflection onto the wet street.
4. One second-floor dark-wood framed residential window directly above the corner shop, softly glowing warm tungsten yellow through translucent curtains.
5. One midground high-pressure sodium streetlamp mounted on a concrete utility pole along the right side of the street near overhanging sycamore leaves, casting warm orange-amber light and long vertical reflections down the wet asphalt roadway.
6. One distant cool-white LED streetlamp further down the narrowing alley on the right, softly illuminating the far background buildings and distant wet pavement.

Lighting & Photography Style:
- Authentic natural night photography with deep realistic dark shadows in unlit areas, dark overcast rainy night sky, strong vertical specular reflections of all 6 lights on the wet asphalt and puddles. Natural filmic exposure, no HDR overprocessing, no neon overload, no watermarks or borders.
```

---

## 1. 分支编辑 Prompt 1：仅关「片儿川」招牌灯箱（保存为 `off_1_sign.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the protruding illuminated corner lightbox signboard ("片儿川") so its internal light is completely switched off.

Strict requirements:
- The signboard box, mounting brackets, and the printed "片儿川" text must remain physically present in the exact same position, now unlit, dark, and only dimly reflecting ambient light from nearby lamps.
- Remove ALL warm red/cream glow, wall spill, shutter spill, and wet-pavement reflections cast specifically by this signboard.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the bare warm bulb above the corner door, (2) the two bright cool-white beverage coolers, (3) the warm glowing second-floor window, (4) the midground orange sodium streetlamp near the sycamore tree, and (5) the distant cool-white LED streetlamp down the alley.
- Do NOT move the camera, do NOT shift or redraw any architectural lines, shutters, wires, leaves, puddles, crates, or plants, and keep the overall image exposure and framing pixel-identical.
```

---

## 2. 分支编辑 Prompt 2：仅关檐下门口白炽灯（保存为 `off_2_door.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the single bare warm tungsten incandescent bulb hanging under the eave above the corner wooden entrance door.

Strict requirements:
- The glass bulb and fixture remain in the exact same spot, completely dark and unlit.
- Remove ALL warm golden light, downward illumination on the wooden door, concrete steps, blue plastic crate, potted plants, adjacent wall, and wet pavement reflections cast specifically by this doorway bulb.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the glowing "片儿川" corner lightbox sign, (2) the two bright cool-white beverage coolers, (3) the warm glowing second-floor window, (4) the midground orange sodium streetlamp, and (5) the distant cool-white LED streetlamp down the alley.
- Do NOT move the camera, do NOT alter any textures, geometry, Chinese characters, wires, leaves, or puddles, and preserve the exact same framing and global exposure.
```

---

## 3. 分支编辑 Prompt 3：仅关侧墙两台冷白饮品冰柜（保存为 `off_3_fridge.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the interior lights of the two side-by-side glass-door beverage display coolers against the building's side wall.

Strict requirements:
- Both beverage cooler cabinets, glass doors, and rows of bottles inside must remain in the exact same position, now completely unlit and dark inside, with only faint dim ambient reflections on the outer glass.
- Remove ALL bright cool-white light spill onto the side wall, concrete curb, adjacent potted plants, and the strong cool-white specular reflections cast by the coolers onto the wet asphalt street.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the glowing "片儿川" corner lightbox sign, (2) the bare warm doorway bulb, (3) the warm glowing second-floor window, (4) the midground orange sodium streetlamp, and (5) the distant cool-white LED streetlamp down the alley.
- Do NOT move the camera, do NOT shift or redraw any architecture, shutters, wires, leaves, or puddles, and preserve pixel-accurate alignment and overall exposure.
```

---

## 4. 分支编辑 Prompt 4：仅关二楼老木窗暖光（保存为 `off_4_window.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the interior room light behind the second-floor wooden-framed residential window above the corner shop.

Strict requirements:
- The wooden window frame, glass panes, and curtains remain in the exact same position, now completely dark and unlit inside, showing only faint dark glass reflections of the night sky and streetlamp.
- Remove ALL warm yellow glow from the window, its window sill, upper wall spill, and any faint warm reflection cast by this window.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the glowing "片儿川" corner lightbox sign, (2) the bare warm doorway bulb, (3) the two bright cool-white beverage coolers, (4) the midground orange sodium streetlamp, and (5) the distant cool-white LED streetlamp down the alley.
- Do NOT move the camera, do NOT change any geometry, textures, shutters, wires, leaves, or puddles, and keep the exact framing and global exposure.
```

---

## 5. 分支编辑 Prompt 5：仅关梧桐树旁暖橙钠灯路灯（保存为 `off_5_sodium.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the midground warm-orange high-pressure sodium streetlamp mounted on the concrete utility pole along the right side of the street near the sycamore branches.

Strict requirements:
- The lamp head, utility pole, overhead wires, and sycamore tree branches remain in the exact same positions, with the lamp completely switched off and dark.
- Remove ALL warm orange-amber light, atmospheric halo around the lamp, orange illumination on the overhanging sycamore leaves, upper building facades, utility poles, and ALL broad orange reflections cast by this streetlamp onto the wet asphalt road and puddles.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the glowing "片儿川" corner lightbox sign, (2) the bare warm doorway bulb, (3) the two bright cool-white beverage coolers, (4) the warm glowing second-floor window, and (5) the distant cool-white LED streetlamp further down the alley.
- Do NOT move the camera, do NOT change any geometry, textures, wires, leaves, or puddles, and keep pixel-identical alignment and overall exposure.
```

---

## 6. 分支编辑 Prompt 6：仅关巷道深处远端白光街灯（保存为 `off_6_far_led.png`）

> 从主图 `base.png` 分支生成。

```text
Edit this exact photograph by turning OFF ONLY the distant cool-white LED streetlamp located far down the narrowing alley on the right.

Strict requirements:
- The distant streetlamp fixture and pole remain in the exact same position, completely switched off, dark, with no bright white glowing core and no light halo.
- Remove ALL cool-white illumination on the far background facades, far utility poles, parked scooter, and the distant white reflection strip on the wet road cast specifically by this far streetlamp.
- Keep ALL OTHER 5 LIGHT SOURCES completely unchanged with identical brightness, color, and reflections: (1) the glowing "片儿川" corner lightbox sign, (2) the bare warm doorway bulb, (3) the two bright cool-white beverage coolers, (4) the warm glowing second-floor window, and (5) the midground warm-orange sodium streetlamp near the sycamore tree.
- Do NOT move the camera, do NOT alter any foreground or midground geometry, shutters, Chinese characters, wires, leaves, or puddles, and keep pixel-identical alignment and overall exposure.
```

---

## 7. 分支编辑 Prompt 7：相机空间法线贴图（保存为 `normal.png`）

> 从主图 `base.png` 分支生成。用于 3D 光球的漫反射 + GGX 湿面高光计算。

```text
Convert this exact photograph into a clean, pixel-aligned, technical OpenGL camera-space surface Normal Map (RGB encoded).

Strict technical encoding:
- Pixel-for-pixel identical geometry, camera perspective, and alignment to the input photograph. Do NOT move, crop, or reinterpret any object.
- OpenGL view-space normal convention:
  - R channel = surface normal X (-1 left = 0, 0 = 128, +1 right = 255)
  - G channel = surface normal Y (-1 down = 0, 0 = 128, +1 up = 255)
  - B channel = surface normal Z (0 perpendicular = 128, +1 facing straight toward camera = 255)
- Color sanity checks:
  - Surfaces facing directly toward the camera are lavender-blue (#8080FF).
  - The flat horizontal wet asphalt road facing straight upward is green-tinted (~#80FF80 to #80F0B0).
  - Left-facing building walls angled toward the right/camera are cyan-blue; right-facing side walls are magenta-violet.
  - Capture crisp geometric surface detail: horizontal ridges of the corrugated metal roll-up shutters, flat window panes, recessed doorframe, 3D box faces of the "片儿川" signboard, boxy beverage coolers, blue crate, potted plants, cylindrical utility poles, and smooth wet asphalt road.
- Pure technical normal map ONLY: completely flat shadeless normal colors, zero lighting, zero shadows, zero reflections, zero glow, zero text overlays, sky rendered flat neutral #8080FF.
```

---

## 8. 分支编辑 Prompt 8：线性米制深度图（保存为 `depth.png`）

> 从主图 `base.png` 分支生成。用于 3D 坐标反投影、18 步接触阴影、8 层雨丝遮挡与距离雾。

```text
Convert this exact photograph into a clean, pixel-aligned, smooth 16-bit-style grayscale Metric Depth Map (near = bright white, far = dark black).

Strict technical encoding:
- Pixel-for-pixel identical geometry, camera perspective, and alignment to the input photograph. Do NOT move, crop, or reinterpret any object.
- Pure grayscale image with smooth, continuous linear-like depth transitions matching real-world metric distances from the camera (0.86m height, 35mm lens):
  - Pure white (#FFFFFF): closest foreground pavement/curb (~1.5 to 2 meters from camera).
  - Light gray: foreground corner building shutters, "片儿川" signboard, entrance steps, blue crate, potted plants (~4 to 7 meters).
  - Medium gray: side wall with the two beverage coolers (~8 to 11 meters), midground utility pole and overhanging sycamore branches (~14 to 18 meters).
  - Dark gray: receding storefronts, parked scooter, and road stretching toward the far alley (~20 to 45 meters).
  - Pure black (#000000): overcast night sky and farthest horizon (>50 meters).
- Crisp depth edges around foreground protruding objects (the "片儿川" signboard, potted plants, blue crate, building corner, utility poles, sycamore branches) so contact shadows can be raymarched accurately.
- Pure technical grayscale depth map ONLY: completely ignore lighting, lamp brightness, shadows, wet reflections, and surface colors (a bright glowing lamp or bright puddle reflection must have the exact depth of its physical surface, NOT brighter depth). No color tint, no text, no borders.
```
