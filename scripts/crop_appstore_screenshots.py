"""
Crop App Store screenshots: remove page chrome + phone bezel, export
iPhone 6.7\" (1290x2796) PNGs for App Store Connect.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

SRC = [
    Path(r"C:\Users\LENOVO\.cursor\projects\e-karins-Backup-Mobile\assets\Screenshot_2026-11-04_105721-ddac9888-bba1-4780-b7a7-bd8c9afbb0a7.png"),
    Path(r"C:\Users\LENOVO\.cursor\projects\e-karins-Backup-Mobile\assets\Screenshot_2026-11-04_105122-fd53a275-4ccc-4418-8b75-0c9f4689749a.png"),
    Path(r"C:\Users\LENOVO\.cursor\projects\e-karins-Backup-Mobile\assets\Screenshot_2026-11-04_105506-dc5a9559-0cbf-43fd-a69b-3d4a93409749.png"),
    Path(r"C:\Users\LENOVO\.cursor\projects\e-karins-Backup-Mobile\assets\Screenshot_2026-11-04_105243-c0e1f708-d8fa-4474-9b3c-7fd918171e29.png"),
]

NAMES = [
    "01-post-login-splash",
    "02-more-menu",
    "03-fleet-dashboard",
    "04-sign-in",
]

# App Store Connect — "iPhone with Dynamic Island (medium display)"
# Accepted portrait sizes: 1179x2556 or 1206x2622
TARGET_W, TARGET_H = 1206, 2622
OUT_DIR = Path(r"e:\karins\Backup Mobile\appstore-screenshots")


def _screen_mask(rgb: np.ndarray) -> np.ndarray:
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    lum = np.maximum(np.maximum(r, g), b)
    greyness = np.maximum(np.maximum(np.abs(r - g), np.abs(g - b)), np.abs(r - b))
    is_page = (lum >= 140) & (greyness <= 18)
    is_bezel = lum <= 14
    return ~(is_page | is_bezel)


def _span_after_bezel(density: np.ndarray, bezel_max: float, screen_min: float) -> tuple[int, int]:
    """
    Walk inward past page chrome → black bezel → return the dense screen span.
    Mockups show a low-density bezel valley between page and UI.
    """
    n = len(density)
    i = 0
    # Optional outer chrome
    while i < n and density[i] >= bezel_max:
        i += 1
    # Black bezel valley
    while i < n and density[i] < bezel_max:
        i += 1
    left = i
    # Screen body
    while i < n and density[i] >= screen_min:
        i += 1
    right = i

    # Mirror from the other side if the first pass failed
    if right - left < n * 0.35:
        j = n - 1
        while j >= 0 and density[j] >= bezel_max:
            j -= 1
        while j >= 0 and density[j] < bezel_max:
            j -= 1
        right = j + 1
        while j >= 0 and density[j] >= screen_min:
            j -= 1
        left = j + 1

    left = max(0, min(left, n - 10))
    right = max(left + 10, min(right, n))
    return left, right


def find_screen_bbox(rgb: np.ndarray) -> tuple[int, int, int, int]:
    mask = _screen_mask(rgb)
    col_density = mask.mean(axis=0)
    row_density = mask.mean(axis=1)

    left, right = _span_after_bezel(col_density, bezel_max=0.20, screen_min=0.55)
    top, bottom = _span_after_bezel(row_density, bezel_max=0.25, screen_min=0.45)

    # Clear rounded-corner / AA fringe
    left = min(left + 1, right - 20)
    right = max(right - 1, left + 20)
    top = min(top + 1, bottom - 40)
    bottom = max(bottom - 1, top + 40)
    return left, top, right, bottom


def fit_to_appstore(screen: Image.Image) -> Image.Image:
    """Fill exact medium Dynamic Island size with cover scale + center crop."""
    sw, sh = screen.size
    target_ratio = TARGET_W / TARGET_H
    src_ratio = sw / sh

    if src_ratio > target_ratio:
        new_h = TARGET_H
        new_w = int(round(sw * (TARGET_H / sh)))
    else:
        new_w = TARGET_W
        new_h = int(round(sh * (TARGET_W / sw)))

    resized = screen.resize((new_w, new_h), Image.Resampling.LANCZOS)
    left = max(0, (new_w - TARGET_W) // 2)
    top = max(0, (new_h - TARGET_H) // 2)
    return resized.crop((left, top, left + TARGET_W, top + TARGET_H))


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    preview_dir = OUT_DIR / "preview-cropped-only"
    preview_dir.mkdir(exist_ok=True)

    for src, name in zip(SRC, NAMES):
        im = Image.open(src).convert("RGB")
        arr = np.array(im)
        left, top, right, bottom = find_screen_bbox(arr)
        screen = Image.fromarray(arr[top:bottom, left:right])

        screen.save(preview_dir / f"{name}.png", optimize=True)
        print(f"{name}: crop=({left},{top})-({right},{bottom}) size={screen.size}")

        appstore = fit_to_appstore(screen)
        out = OUT_DIR / f"{name}-{TARGET_W}x{TARGET_H}.png"
        appstore.save(out, optimize=True)
        print(f"  -> {out.name} {appstore.size}")


if __name__ == "__main__":
    main()
