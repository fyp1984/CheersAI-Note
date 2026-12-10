#!/usr/bin/env python3
"""生成一张 1024x1024 的占位应用图标 PNG（仅用标准库，无第三方依赖）。

用途：让 `tauri build` 在缺少品牌图标时也能出包。正式发布请用品牌图标替换：
  pnpm -C packages/platform/desktop run tauri icon /path/to/brand-icon.png
"""

from __future__ import annotations

import struct
import sys
import zlib

W = H = 1024


def pixel(x: int, y: int) -> tuple[int, int, int, int]:
    u = x / (W - 1)
    v = y / (H - 1)
    # 品牌色渐变：蓝 → 紫
    r = int(0x4C + (0x7C - 0x4C) * (0.5 * u + 0.5 * v))
    g = int(0x9A + (0x5C - 0x9A) * u)
    b = int(0xFF - 0x20 * v)
    # 一条柔和对角高光
    d = abs((u + v) - 1.0)
    lift = int(40 * max(0.0, 1.0 - d * 1.6))
    return (min(255, r + lift), min(255, g + lift), min(255, b + lift), 255)


def chunk(typ: bytes, data: bytes) -> bytes:
    body = typ + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def main() -> int:
    out = sys.argv[1] if len(sys.argv) > 1 else "app-icon.png"
    raw = bytearray()
    for y in range(H):
        raw.append(0)  # 每行 filter 类型 0
        for x in range(W):
            raw += bytes(pixel(x, y))
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)  # 8-bit RGBA
    png = sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    with open(out, "wb") as fh:
        fh.write(png)
    print(f"已生成占位图标：{out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
