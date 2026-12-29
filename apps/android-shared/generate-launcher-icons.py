#!/usr/bin/env python3
"""Generate Android adaptive & legacy launcher icons with proper safe-zone padding.

Fixes cropped bottom pills (SHOP / ADMIN) and clipped rounded borders on Android
API 26+ adaptive icon launchers (circle, squircle, rounded square, teardrop).

Usage:
  python3 apps/android-shared/generate-launcher-icons.py \
    --src apps/android-shop/www/icon.png \
    --res apps/android-shop/android/app/src/main/res \
    --scale 0.68
"""

import argparse
from pathlib import Path
from PIL import Image, ImageDraw

LEGACY_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

# Android Adaptive Icon canvas is 108dp × 108dp (visible viewport: center 72dp;
# strict safe zone circle: center 66dp).
ADAPTIVE_SIZES = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}


def avg_patch(px, x0, y0, x1, y1):
    rs = gs = bs = n = 0
    for y in range(max(0, y0), max(1, y1)):
        for x in range(max(0, x0), max(1, x1)):
            r, g, b, _ = px[x, y]
            rs += r
            gs += g
            bs += b
            n += 1
    return (rs / n, gs / n, bs / n)


def build_background(src: Image.Image, out_size: int) -> tuple[Image.Image, str]:
    """Create a seamless full-bleed background canvas matching the icon's 4 corners."""
    w, h = src.size
    px = src.load()
    m = max(4, min(w, h) // 48)
    tl = avg_patch(px, 0, 0, m, m)
    tr = avg_patch(px, w - m, 0, w, m)
    bl = avg_patch(px, 0, h - m, m, h)
    br = avg_patch(px, w - m, h - m, w, h)

    bg = Image.new("RGBA", (out_size, out_size))
    out = bg.load()
    denom = max(1, out_size - 1)
    for y in range(out_size):
        ty = y / denom
        for x in range(out_size):
            tx = x / denom
            r = (tl[0] * (1 - tx) + tr[0] * tx) * (1 - ty) + (bl[0] * (1 - tx) + br[0] * tx) * ty
            g = (tl[1] * (1 - tx) + tr[1] * tx) * (1 - ty) + (bl[1] * (1 - tx) + br[1] * tx) * ty
            b = (tl[2] * (1 - tx) + tr[2] * tx) * (1 - ty) + (bl[2] * (1 - tx) + br[2] * tx) * ty
            out[x, y] = (int(round(r)), int(round(g)), int(round(b)), 255)

    avg_r = int(round((tl[0] + tr[0] + bl[0] + br[0]) / 4))
    avg_g = int(round((tl[1] + tr[1] + bl[1] + br[1]) / 4))
    avg_b = int(round((tl[2] + tr[2] + bl[2] + br[2]) / 4))
    return bg, f"#{avg_r:02x}{avg_g:02x}{avg_b:02x}"


def build_foreground(src: Image.Image, out_size: int, scale: float) -> Image.Image:
    """Place scaled icon centered in the 108dp safe zone with soft edge feathering.

    Feathering the outermost ~6% margin of the scaled square makes it blend seamlessly
    into the matching gradient background layer with zero visible seam even during
    Android launcher parallax movement.
    """
    fg_size = max(1, int(round(out_size * scale)))
    scaled = src.resize((fg_size, fg_size), Image.Resampling.LANCZOS)

    # Create smooth alpha mask that is 100% opaque across the central 88% (covering the
    # entire printer box + SHOP/ADMIN pill) and feathers smoothly to 0 at the square edge.
    mask = Image.new("L", (fg_size, fg_size), 255)
    mp = mask.load()
    feather = max(2, int(round(fg_size * 0.06)))
    for y in range(fg_size):
        dy = min(y, fg_size - 1 - y)
        ay = 1.0 if dy >= feather else dy / feather
        for x in range(fg_size):
            dx = min(x, fg_size - 1 - x)
            ax = 1.0 if dx >= feather else dx / feather
            # Smoothstep ease for zero hard edges
            a = min(ax, ay)
            a = a * a * (3.0 - 2.0 * a)
            if a < 0.999:
                mp[x, y] = int(round(255 * a))

    r, g, b, a_src = scaled.split()
    a_out = Image.eval(a_src, lambda v: v)
    # Multiply original alpha by feather mask
    a_px = a_out.load()
    m_px = mask.load()
    for y in range(fg_size):
        for x in range(fg_size):
            if m_px[x, y] < 255:
                a_px[x, y] = (a_px[x, y] * m_px[x, y]) // 255
    scaled = Image.merge("RGBA", (r, g, b, a_out))

    canvas = Image.new("RGBA", (out_size, out_size), (0, 0, 0, 0))
    offset = (out_size - fg_size) // 2
    canvas.alpha_composite(scaled, (offset, offset))
    return canvas


def build_legacy_round(composed: Image.Image) -> Image.Image:
    size = composed.size[0]
    ss = size * 4
    circle = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(circle)
    draw.ellipse((0, 0, ss - 1, ss - 1), fill=255)
    mask = circle.resize((size, size), Image.Resampling.LANCZOS)
    out = composed.copy()
    out.putalpha(mask)
    return out


def generate_icons(src_path: Path, res_dir: Path, scale: float, preview_dir: Path | None = None) -> str:
    src = Image.open(src_path).convert("RGBA")
    bg_hi, fallback_hex = build_background(src, 432)
    fg_hi = build_foreground(src, 432, scale)

    # Generate adaptive mipmap layers (exact 108dp × density)
    for folder, px in ADAPTIVE_SIZES.items():
        d = res_dir / folder
        d.mkdir(parents=True, exist_ok=True)
        bg_hi.resize((px, px), Image.Resampling.LANCZOS).save(d / "ic_launcher_background.png")
        fg_hi.resize((px, px), Image.Resampling.LANCZOS).save(d / "ic_launcher_foreground.png")

    # Generate legacy icons from the 72dp visible viewport (center 66.7% of 108dp)
    crop_pad = (432 - int(round(432 * (72 / 108)))) // 2
    composed_hi = bg_hi.copy()
    composed_hi.alpha_composite(fg_hi)
    viewport_hi = composed_hi.crop((crop_pad, crop_pad, 432 - crop_pad, 432 - crop_pad))
    for folder, px in LEGACY_SIZES.items():
        d = res_dir / folder
        d.mkdir(parents=True, exist_ok=True)
        sq = viewport_hi.resize((px, px), Image.Resampling.LANCZOS)
        sq.save(d / "ic_launcher.png")
        build_legacy_round(sq).save(d / "ic_launcher_round.png")

    # Update adaptive icon XMLs to use seamless mipmap background + foreground
    anydpi = res_dir / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    adaptive_xml = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@mipmap/ic_launcher_background"/>\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n'
        '</adaptive-icon>\n'
    )
    (anydpi / "ic_launcher.xml").write_text(adaptive_xml, encoding="utf-8")
    (anydpi / "ic_launcher_round.xml").write_text(adaptive_xml, encoding="utf-8")

    # Update solid fallback color (replaces Capacitor's default bright white)
    values = res_dir / "values"
    values.mkdir(parents=True, exist_ok=True)
    (values / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<resources>\n'
        f'    <color name="ic_launcher_background">{fallback_hex}</color>\n'
        '</resources>\n',
        encoding="utf-8",
    )

    if preview_dir is not None:
        preview_dir.mkdir(parents=True, exist_ok=True)
        composed_hi.save(preview_dir / f"{src_path.parent.parent.name}-adaptive-full.png")
        viewport_hi.save(preview_dir / f"{src_path.parent.parent.name}-viewport.png")

    return fallback_hex


def main():
    p = argparse.ArgumentParser(description="Generate safe-zone Android adaptive & legacy launcher icons")
    p.add_argument("--src", required=True, type=Path, help="Path to square source icon.png")
    p.add_argument("--res", required=True, type=Path, help="Path to Android res/ directory")
    p.add_argument("--scale", type=float, default=0.68, help="Foreground icon scale inside 108dp canvas (default: 0.68)")
    p.add_argument("--preview-dir", type=Path, default=None, help="Optional directory to write preview renders")
    args = p.parse_args()

    if not args.src.is_file():
        raise SystemExit(f"Source icon not found: {args.src}")
    if not (0.45 <= args.scale <= 0.85):
        raise SystemExit(f"Invalid --scale {args.scale}; expected 0.45..0.85")

    hex_bg = generate_icons(args.src, args.res, args.scale, args.preview_dir)
    print(f"Generated adaptive + legacy icons for {args.src} (scale={args.scale}, fallback_bg={hex_bg})")


if __name__ == "__main__":
    main()
