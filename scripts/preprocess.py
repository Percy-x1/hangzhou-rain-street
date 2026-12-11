import json
import os
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from skimage.registration import phase_cross_correlation

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "raw_assets"
OUT_DIR = ROOT / "public" / "assets"
DEBUG_DIR = ROOT / "debug_out"

LIGHTS = [
    {
        "id": "sign",
        "file": "off_1_sign.jpeg",
        "label": "片儿川招牌",
        "type": "fluorescent",
        "color_hex": "#ff8f6b",
        "default_intensity": 1.0,
    },
    {
        "id": "door",
        "file": "off_2_door.jpeg",
        "label": "檐下门口灯",
        "type": "incandescent",
        "color_hex": "#ffca7a",
        "default_intensity": 1.0,
    },
    {
        "id": "fridge",
        "file": "off_3_fridge.jpeg",
        "label": "饮品冰柜",
        "type": "fluorescent",
        "color_hex": "#cdeeff",
        "default_intensity": 1.0,
    },
    {
        "id": "window",
        "file": "off_4_window.jpeg",
        "label": "二楼老木窗",
        "type": "incandescent",
        "color_hex": "#ffb966",
        "default_intensity": 1.0,
    },
    {
        "id": "sodium",
        "file": "off_5_sodium.jpeg",
        "label": "梧桐钠灯路灯",
        "type": "sodium",
        "color_hex": "#ff9a3c",
        "default_intensity": 1.0,
    },
    {
        "id": "far_led",
        "file": "off_6_far_led.jpeg",
        "label": "巷尾远端街灯",
        "type": "led",
        "color_hex": "#b7dcff",
        "default_intensity": 1.0,
    },
]


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, np.power((c + 0.055) / 1.055, 2.4))


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1.0 / 2.4) - 0.055)


def load_rgb_float(path: Path, target_size=None) -> np.ndarray:
    img = Image.open(path).convert("RGB")
    if target_size is not None and img.size != target_size:
        img = img.resize(target_size, Image.Resampling.LANCZOS)
    return np.asarray(img, dtype=np.float32) / 255.0


def lum(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def align_image(base_gray: np.ndarray, target_rgb: np.ndarray) -> tuple[np.ndarray, tuple[float, float]]:
    target_gray = lum(target_rgb)
    # Phase cross correlation with upsample_factor=50 (subpixel accuracy)
    shift, _, _ = phase_cross_correlation(base_gray, target_gray, upsample_factor=50)
    dy, dx = float(shift[0]), float(shift[1])
    M = np.array([[1.0, 0.0, dx], [0.0, 1.0, dy]], dtype=np.float32)
    h, w = target_rgb.shape[:2]
    aligned = cv2.warpAffine(
        target_rgb,
        M,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )
    return np.clip(aligned, 0.0, 1.0), (dy, dx)


def calibrate_exposure(base_lin: np.ndarray, off_lin: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Match global exposure & color shift on pixels unaffected by the turned-off light."""
    b_lum = lum(base_lin)
    o_lum = lum(off_lin)

    valid = (b_lum > 0.012) & (b_lum < 0.72) & (o_lum > 0.010)
    ratios = np.log((b_lum[valid] + 1e-6) / (o_lum[valid] + 1e-6))

    # Peak of log-ratio histogram corresponds to unaffected pixels (since turning off a light
    # pushes log(base/off) to large positive values, while unaffected pixels form a tight mode).
    hist, edges = np.histogram(ratios, bins=240, range=(-0.25, 0.35))
    peak_idx = int(np.argmax(hist))
    mode_log = 0.5 * (edges[peak_idx] + edges[peak_idx + 1])

    # Select pixels tightly around the mode (unaffected region)
    log_map = np.log((b_lum + 1e-6) / (o_lum + 1e-6))
    unaffected = valid & (np.abs(log_map - mode_log) < 0.07)

    scales = np.ones(3, dtype=np.float32)
    if np.count_nonzero(unaffected) > 1000:
        for c in range(3):
            chan_valid = unaffected & (off_lin[..., c] > 0.008) & (base_lin[..., c] > 0.008)
            if np.count_nonzero(chan_valid) > 500:
                scales[c] = float(np.median(base_lin[..., c][chan_valid] / off_lin[..., c][chan_valid]))

    # Clamp scales to plausible Nano Banana global drift bounds
    scales = np.clip(scales, 0.88, 1.18)
    calibrated = off_lin * scales[None, None, :]
    return calibrated, scales


def clean_light_layer(
    signed_diff_lin: np.ndarray, base_lin: np.ndarray, light_id: str
) -> np.ndarray:
    """
    Separate true illumination drop from SynthID watermark & repaint noise.
    Key physical property:
    - Real light turned off has a strictly POSITIVE signed DC difference (base - off > 0)
      across its illuminated area.
    - SynthID watermark & micro-repaint differences are zero-mean (+/- oscillating),
      so their signed Gaussian mean cancels to ~0 and their pos/(pos+neg) ratio is ~0.5.
    """
    signed_e = lum(signed_diff_lin)
    pos_diff = np.maximum(signed_diff_lin, 0.0)
    pos_e = lum(pos_diff)
    neg_e = np.maximum(-signed_e, 0.0)
    base_e = lum(base_lin)
    h, w = signed_e.shape

    # Signed local means cancel zero-mean SynthID stripes completely!
    low_signed = cv2.GaussianBlur(signed_e, (0, 0), sigmaX=18.0, sigmaY=18.0)
    low_base = cv2.GaussianBlur(base_e, (0, 0), sigmaX=18.0, sigmaY=18.0)
    med_signed = cv2.GaussianBlur(signed_e, (0, 0), sigmaX=6.0, sigmaY=6.0)
    med_base = cv2.GaussianBlur(base_e, (0, 0), sigmaX=6.0, sigmaY=6.0)

    # Local positive-vs-negative dominance (real light ~ 0.9-1.0, SynthID ~ 0.5)
    low_pos = cv2.GaussianBlur(pos_e, (0, 0), sigmaX=14.0, sigmaY=14.0)
    low_neg = cv2.GaussianBlur(neg_e, (0, 0), sigmaX=14.0, sigmaY=14.0)
    pos_dominance = low_pos / (low_pos + low_neg + 1e-5)

    rel_low = low_signed / (low_base + 0.018)
    rel_med = med_signed / (med_base + 0.015)

    # Tuned gates: broad illumination OR sharp specular/emitter core, both requiring strong positive dominance
    broad_ok = (low_signed > 0.0038) & (rel_low > 0.11) & (pos_dominance > 0.74)
    core_ok = (med_signed > 0.014) & (rel_med > 0.20) & (pos_dominance > 0.72)
    if light_id == "far_led":
        broad_ok = (low_signed > 0.0020) & (rel_low > 0.085) & (pos_dominance > 0.72)
        core_ok = (med_signed > 0.008) & (rel_med > 0.16) & (pos_dominance > 0.70)

    seed_mask = (broad_ok | core_ok).astype(np.uint8)

    # Close small gaps within genuine reflections
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    seed_closed = cv2.morphologyEx(seed_mask, cv2.MORPH_CLOSE, kernel)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(seed_closed, connectivity=8)
    if num_labels <= 1:
        return pos_diff * 0.0

    comp_pos = np.bincount(labels.ravel(), weights=pos_e.ravel(), minlength=num_labels)
    comp_neg = np.bincount(labels.ravel(), weights=neg_e.ravel(), minlength=num_labels)
    areas = stats[:, cv2.CC_STAT_AREA]

    max_energy = float(np.max(comp_pos[1:])) if num_labels > 1 else 1.0
    total_energy = float(np.sum(comp_pos[1:])) + 1e-8

    keep_lut = np.zeros(num_labels, dtype=np.float32)
    kept_count = 0
    for lbl in range(1, num_labels):
        area = int(areas[lbl])
        p_e = float(comp_pos[lbl])
        n_e = float(comp_neg[lbl])
        purity = p_e / (p_e + n_e + 1e-6)
        rel_energy = p_e / max(max_energy, 1e-8)

        # Keep components with real positive light dominance & sufficient energy/size
        if purity > 0.76 and (rel_energy > 0.0025 or (area >= 220 and p_e / max(area, 1) > 0.008)):
            keep_lut[lbl] = 1.0
            kept_count += 1

    keep_mask = keep_lut[labels]

    # Softly expand & feather the valid light region so natural falloff tails stay silky smooth
    dil_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (21, 21))
    keep_mask = cv2.dilate(keep_mask, dil_kernel)
    keep_mask = cv2.GaussianBlur(keep_mask, (0, 0), sigmaX=12.0, sigmaY=12.0)
    keep_mask = np.clip(keep_mask, 0.0, 1.0)

    # Combine spatial envelope with per-pixel positive dominance to suppress SynthID even at edges
    edge_gate = np.clip((pos_dominance - 0.58) / 0.24, 0.0, 1.0)
    final_mask = keep_mask * np.maximum(edge_gate, keep_mask * 0.85)

    cleaned = pos_diff * final_mask[..., None]
    e_clean = lum(cleaned)
    soft_floor = np.clip((e_clean - 0.0004) / 0.0014, 0.0, 1.0)
    cleaned = cleaned * soft_floor[..., None]

    print(f"  [{light_id}] components kept: {kept_count}/{num_labels - 1}, total_energy={total_energy:.1f}")
    return cleaned


def enhance_far_led_residual(
    diff_far: np.ndarray,
    base_lin: np.ndarray,
    other_sum_lin: np.ndarray,
    normal_rgb: np.ndarray,
) -> np.ndarray:
    """
    The 6th light (far white LED) turned off its bulb cleanly, leaving a faint cool-white
    halo and cool wet-road reflection in the far right alley. Capture that residual cool-white
    illumination cleanly into L_far without touching other lights.
    """
    h, w = base_lin.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h

    # Remaining light in base after subtracting other 5 lights + current far_led diff
    rem = np.maximum(base_lin - other_sum_lin - diff_far, 0.0)
    rem_r, rem_g, rem_b = rem[..., 0], rem[..., 1], rem[..., 2]
    rem_lum = lum(rem)

    # Cool-white signature (blue/cyan relatively strong compared to orange sodium)
    coolness = np.clip((rem_b - 0.72 * rem_r) / (rem_lum + 0.015) + 0.5, 0.0, 1.0)

    # Spatial envelope around the far alley LED halo + far wet road strip
    # Far LED head is around u=0.865, v=0.425; far road reflection strip u=0.80..0.92, v=0.62..0.82
    halo_env = np.exp(-(((u - 0.865) / 0.055) ** 2 + ((v - 0.43) / 0.075) ** 2))
    road_env = np.exp(-(((u - 0.855) / 0.075) ** 2 + ((v - 0.695) / 0.095) ** 2))

    # Upward-facing road mask from normal map (G channel high)
    up_mask = np.clip((normal_rgb[..., 1] - 0.65) / 0.25, 0.0, 1.0)

    extra_weight = np.clip(0.55 * halo_env * coolness + 0.65 * road_env * up_mask * coolness, 0.0, 0.78)
    extra = rem * extra_weight[..., None]

    # Ensure we never exceed remaining base energy
    combined = np.minimum(diff_far + extra, np.maximum(base_lin - other_sum_lin, 0.0))
    return combined


def find_light_anchor(diff_lin: np.ndarray, depth_gray: np.ndarray, light_id: str) -> dict:
    """Find the physical 2D UV and depth of the lamp emitter for backlighting rain & fog glow."""
    e = lum(diff_lin)
    h, w = e.shape

    # Restrict search slightly for large area lights (sodium/fridge) to find the emitter core, not road reflection
    search_e = e.copy()
    if light_id == "sodium":
        search_e[int(h * 0.45) :, :] = 0.0
    elif light_id == "far_led":
        search_e[int(h * 0.55) :, :] = 0.0
    elif light_id == "fridge":
        search_e[int(h * 0.78) :, :] = 0.0
    elif light_id == "sign":
        search_e[int(h * 0.42) :, :] = 0.0
    elif light_id == "door":
        search_e[int(h * 0.50) :, :] = 0.0
    elif light_id == "window":
        search_e[int(h * 0.38) :, :] = 0.0

    # Blur slightly to avoid single-pixel spike
    blurred = cv2.GaussianBlur(search_e, (0, 0), sigmaX=7.0, sigmaY=7.0)
    max_val = float(np.max(blurred))
    if max_val <= 1e-6:
        return {"uv": [0.5, 0.5], "depth_norm": 0.5, "tint": [1.0, 1.0, 1.0]}

    # Centroid of top 92%+ peak region
    peak_mask = blurred >= max_val * 0.88
    ys, xs = np.nonzero(peak_mask)
    cy = float(np.mean(ys))
    cx = float(np.mean(xs))

    # Dominant RGB tint from top pixels
    top_rgb = diff_lin[peak_mask]
    mean_rgb = np.mean(top_rgb, axis=0)
    mean_rgb = mean_rgb / (np.max(mean_rgb) + 1e-6)

    # Sample depth near emitter
    d_val = float(depth_gray[int(np.clip(cy, 0, h - 1)), int(np.clip(cx, 0, w - 1))])

    return {
        "uv": [round(cx / w, 4), round(cy / h, 4)],
        "depth_norm": round(d_val, 4),
        "tint": [round(float(c), 4) for c in mean_rgb],
    }


def save_srgb_png(linear_rgb: np.ndarray, path: Path) -> None:
    srgb = linear_to_srgb(linear_rgb)
    u8 = np.clip(np.round(srgb * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(u8, mode="RGB").save(path, format="PNG", optimize=True)


def save_u8_png(rgb_float: np.ndarray, path: Path) -> None:
    u8 = np.clip(np.round(rgb_float * 255.0), 0, 255).astype(np.uint8)
    if u8.ndim == 2:
        Image.fromarray(u8, mode="L").save(path, format="PNG", optimize=True)
    else:
        Image.fromarray(u8, mode="RGB").save(path, format="PNG", optimize=True)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    DEBUG_DIR.mkdir(parents=True, exist_ok=True)

    base_srgb = load_rgb_float(RAW_DIR / "base.jpeg")
    h, w = base_srgb.shape[:2]
    print(f"Loaded base.jpeg: {w}x{h}")

    base_lin = srgb_to_linear(base_srgb)
    base_gray = lum(base_srgb)

    # Load and align normal & depth maps
    normal_srgb = load_rgb_float(RAW_DIR / "normal.jpeg", target_size=(w, h))
    depth_srgb = load_rgb_float(RAW_DIR / "depth.jpeg", target_size=(w, h))
    depth_gray = lum(depth_srgb)

    # Check alignment of normal/depth using gradient magnitude so lighting differences don't mislead
    def grad_mag(g: np.ndarray) -> np.ndarray:
        gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
        return np.hypot(gx, gy)

    base_grad = grad_mag(base_gray)
    norm_shift, _, _ = phase_cross_correlation(base_grad, grad_mag(lum(normal_srgb)), upsample_factor=20)
    depth_shift, _, _ = phase_cross_correlation(base_grad, grad_mag(depth_gray), upsample_factor=20)
    print(f"Geometry shifts -> normal: dy={norm_shift[0]:+.2f}, dx={norm_shift[1]:+.2f} | depth: dy={depth_shift[0]:+.2f}, dx={depth_shift[1]:+.2f}")

    # Only warp geometry maps if shift is small and plausible (< 8 px)
    if np.hypot(norm_shift[0], norm_shift[1]) < 8.0:
        M = np.array([[1.0, 0.0, float(norm_shift[1])], [0.0, 1.0, float(norm_shift[0])]], dtype=np.float32)
        normal_srgb = np.clip(cv2.warpAffine(normal_srgb, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE), 0.0, 1.0)
    if np.hypot(depth_shift[0], depth_shift[1]) < 8.0:
        M = np.array([[1.0, 0.0, float(depth_shift[1])], [0.0, 1.0, float(depth_shift[0])]], dtype=np.float32)
        depth_gray = np.clip(cv2.warpAffine(depth_gray, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE), 0.0, 1.0)

    # Process each light-off image
    light_layers: dict[str, np.ndarray] = {}
    meta_lights = []

    for item in LIGHTS:
        lid = item["id"]
        path = RAW_DIR / item["file"]
        off_srgb = load_rgb_float(path, target_size=(w, h))
        aligned_srgb, (dy, dx) = align_image(base_gray, off_srgb)
        off_lin = srgb_to_linear(aligned_srgb)
        cal_lin, scales = calibrate_exposure(base_lin, off_lin)

        signed_diff = base_lin - cal_lin
        cleaned_diff = clean_light_layer(signed_diff, base_lin, lid)
        light_layers[lid] = cleaned_diff

        print(
            f"Processed {lid:8s} | shift=(dy={dy:+.3f}, dx={dx:+.3f}) | "
            f"exposure_scale=({scales[0]:.4f}, {scales[1]:.4f}, {scales[2]:.4f}) | "
            f"max_diff={float(np.max(cleaned_diff)):.4f}"
        )

    # Enhance far_led residual cool-white halo / wet-road glint safely
    other_sum = sum(v for k, v in light_layers.items() if k != "far_led")
    light_layers["far_led"] = enhance_far_led_residual(light_layers["far_led"], base_lin, other_sum, normal_srgb)

    # Compute total sum & prevent over-subtraction in overlapping areas
    total_sum = sum(light_layers.values())
    all_off_lin = np.maximum(base_lin - total_sum, 0.0)

    # Build wet road / roughness mask from normal map & depth
    # Morphological open eliminates thin horizontal shutter slats while preserving broad wet pavement
    yy = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None]
    road_up = (normal_srgb[..., 1] > 0.72).astype(np.uint8)
    open_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    road_clean = cv2.morphologyEx(road_up, cv2.MORPH_OPEN, open_k).astype(np.float32)
    road_lower = np.clip((yy - 0.56) / 0.10, 0.0, 1.0)
    wet_road_mask = cv2.GaussianBlur(road_clean * road_lower, (0, 0), sigmaX=3.0, sigmaY=3.0)

    # Save web-ready textures (1920x1080 or native — let's keep 2048x1152 for crispness & fast GPU load)
    out_w, out_h = (w, h) if w <= 2048 else (2048, int(round(2048 * h / w)))
    print(f"Exporting web assets at {out_w}x{out_h} to {OUT_DIR} ...")

    def resize_arr(arr: np.ndarray) -> np.ndarray:
        if arr.shape[1] == out_w and arr.shape[0] == out_h:
            return arr
        return cv2.resize(arr, (out_w, out_h), interpolation=cv2.INTER_AREA)

    # Save base (JPEG high quality or PNG — PNG keeps exact 0/255 fidelity with light layers!)
    save_srgb_png(resize_arr(base_lin), OUT_DIR / "base.png")
    save_u8_png(resize_arr(normal_srgb), OUT_DIR / "normal.png")
    save_u8_png(resize_arr(depth_gray), OUT_DIR / "depth.png")
    save_u8_png(resize_arr(wet_road_mask), OUT_DIR / "wet_mask.png")

    for item in LIGHTS:
        lid = item["id"]
        layer = light_layers[lid]
        save_srgb_png(resize_arr(layer), OUT_DIR / f"light_{lid}.png")

        # Also save a 1/4-res soft blurred glow map per light for realistic volumetric fog scatter
        glow_small = cv2.resize(layer, (out_w // 4, out_h // 4), interpolation=cv2.INTER_AREA)
        glow_blur = cv2.GaussianBlur(glow_small, (0, 0), sigmaX=18.0, sigmaY=18.0)
        glow_blur = np.clip(glow_blur * 1.6, 0.0, 1.0)
        save_srgb_png(glow_blur, OUT_DIR / f"glow_{lid}.png")

        anchor = find_light_anchor(layer, depth_gray, lid)
        meta_lights.append({**item, **anchor})

    meta = {
        "width": out_w,
        "height": out_h,
        "aspect": round(out_w / out_h, 6),
        "camera": {
            "focal_mm": 35.0,
            "height_m": 0.86,
            "near_m": 1.6,
            "far_m": 52.0,
            "focus_m": 6.0,
        },
        "lights": meta_lights,
    }
    (OUT_DIR / "scene_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    # Build a diagnostic 3x3 contact sheet to visually inspect all 6 layers + base + all-off + wet mask
    tw, th = 640, 360
    tiles = []

    def make_tile(img_srgb: np.ndarray, title: str) -> np.ndarray:
        if img_srgb.ndim == 2:
            img_srgb = np.stack([img_srgb] * 3, axis=-1)
        resized = cv2.resize(np.clip(img_srgb * 255.0, 0, 255).astype(np.uint8), (tw, th), interpolation=cv2.INTER_AREA)
        cv2.rectangle(resized, (0, 0), (310, 30), (0, 0, 0), -1)
        cv2.putText(resized, title, (10, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 235, 180), 2, cv2.LINE_AA)
        return resized

    tiles.append(make_tile(linear_to_srgb(base_lin), "0: BASE (All On)"))
    tiles.append(make_tile(linear_to_srgb(all_off_lin), "ALL 6 OFF (Reconstructed)"))
    tiles.append(make_tile(wet_road_mask, "WET ROAD MASK"))
    for item in LIGHTS:
        lid = item["id"]
        # Boost slightly (2x linear) only in contact sheet so faint reflections are visible
        vis = linear_to_srgb(np.clip(light_layers[lid] * 1.8, 0.0, 1.0))
        tiles.append(make_tile(vis, f"LAYER: {lid}"))

    rows = [np.hstack(tiles[r * 3 : (r + 1) * 3]) for r in range(3)]
    sheet = np.vstack(rows)
    Image.fromarray(sheet, mode="RGB").save(DEBUG_DIR / "contact_sheet.jpg", quality=92)
    print(f"Done! Saved diagnostic contact sheet to {DEBUG_DIR / 'contact_sheet.jpg'}")


if __name__ == "__main__":
    main()
