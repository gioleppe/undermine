"""Verification script for UNDERMINE CAD GLBs and solid .voxbin voxel modules."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = REPO_ROOT / "public" / "models"
VOXELS_DIR = REPO_ROOT / "public" / "voxels"

EXPECTED_MODULES = [
    "pillar_square",
    "pillar_fluted",
    "arch_span",
    "beam_lintel",
    "slab_ribbed",
    "wall_opening",
    "buttress",
    "keystone_cap",
    "bunker_panel",
    "quarry_pier",
]


def verify_glb(path: Path) -> int:
    assert path.is_file(), f"Missing GLB: {path}"
    data = path.read_bytes()
    assert len(data) >= 20, f"GLB too small: {path} ({len(data)} bytes)"
    magic, version, length = struct.unpack("<4sII", data[:12])
    assert magic == b"glTF", f"Invalid GLB magic in {path}: {magic!r}"
    assert version == 2, f"Unsupported glTF version in {path}: {version}"
    assert length == len(data), f"GLB length mismatch in {path}: header={length}, actual={len(data)}"
    return len(data)


def verify_models() -> dict:
    manifest_path = MODELS_DIR / "manifest.json"
    assert manifest_path.is_file(), f"Missing manifest: {manifest_path}"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    for key in ("body", "chuck", "bit"):
        assert key in manifest and isinstance(manifest[key], str), f"Missing string key {key!r}"
        glb_path = MODELS_DIR / manifest[key]
        size = verify_glb(glb_path)
        print(f"[OK] {manifest[key]:16s}  {size:>10,} bytes  (valid glTF 2.0 binary)")

    for key in ("chuckOffset", "bitOffset", "tipOffset"):
        vec = manifest.get(key)
        assert isinstance(vec, list) and len(vec) == 3, f"Invalid {key!r}: {vec!r}"
        assert all(isinstance(v, (int, float)) and np.isfinite(v) for v in vec), f"Non-finite {key!r}: {vec!r}"

    # Ensure drill parts progress forward along -Z
    assert manifest["chuckOffset"][2] < 0, "chuckOffset.z should be negative (-Z forward)"
    assert manifest["bitOffset"][2] < manifest["chuckOffset"][2], "bitOffset.z should be ahead of chuckOffset.z"
    assert manifest["tipOffset"][2] < manifest["bitOffset"][2], "tipOffset.z should be ahead of bitOffset.z"
    print(f"[OK] manifest.json     {json.dumps(manifest)}")
    return manifest


def verify_voxbin(path: Path, entry: dict) -> tuple[int, int, int, int, int, int]:
    assert path.is_file(), f"Missing voxbin: {path}"
    data = path.read_bytes()
    assert len(data) >= 12, f"voxbin too small: {path}"
    magic, version, w, h, d, flags = struct.unpack("<4sBHHHB", data[:12])
    assert magic == b"VOXB", f"Invalid magic in {path}: {magic!r}"
    assert version == 1, f"Unexpected version in {path}: {version}"
    assert flags == 0, f"Unexpected flags in {path}: {flags}"

    expected_bytes = 12 + w * h * d
    assert len(data) == expected_bytes, f"Payload size mismatch in {path}: got {len(data)}, expected {expected_bytes}"

    assert entry["width"] == w and entry["height"] == h and entry["depth"] == d, (
        f"Dimension mismatch for {path.name}: catalog=({entry['width']},{entry['height']},{entry['depth']}), "
        f"file=({w},{h},{d})"
    )

    arr = np.frombuffer(data, dtype=np.uint8, offset=12).reshape((h, d, w))
    solid_mask = arr != 0
    solid_count = int(np.count_nonzero(solid_mask))
    assert solid_count > 0, f"Empty voxel module: {path.name}"
    assert solid_count == entry["solidCount"], (
        f"solidCount mismatch for {path.name}: catalog={entry['solidCount']}, file={solid_count}"
    )

    mat_ids = set(int(v) for v in np.unique(arr[solid_mask]))
    assert mat_ids == {entry["defaultMaterial"]}, (
        f"Material mismatch for {path.name}: expected {{{entry['defaultMaterial']}}}, got {mat_ids}"
    )

    # Check interior solidity: solid voxels whose all 6 orthogonal neighbors are solid
    if h >= 3 and d >= 3 and w >= 3:
        interior = (
            solid_mask[1:-1, 1:-1, 1:-1]
            & solid_mask[:-2, 1:-1, 1:-1]
            & solid_mask[2:, 1:-1, 1:-1]
            & solid_mask[1:-1, :-2, 1:-1]
            & solid_mask[1:-1, 2:, 1:-1]
            & solid_mask[1:-1, 1:-1, :-2]
            & solid_mask[1:-1, 1:-1, 2:]
        )
        interior_count = int(np.count_nonzero(interior))
    else:
        interior_count = 0

    assert interior_count > 0, f"Hollow shell detected in {path.name}: interior_count={interior_count}"
    return w, h, d, solid_count, interior_count, entry["defaultMaterial"]


def verify_voxels() -> None:
    catalog_path = VOXELS_DIR / "catalog.json"
    assert catalog_path.is_file(), f"Missing catalog: {catalog_path}"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))

    assert catalog.get("version") == 1, f"Bad catalog version: {catalog.get('version')}"
    assert abs(catalog.get("voxelSize", 0) - 0.15) < 1e-6, f"Bad voxelSize: {catalog.get('voxelSize')}"
    modules = catalog.get("modules", {})

    for name in EXPECTED_MODULES:
        assert name in modules, f"Missing module in catalog.json: {name}"
        entry = modules[name]
        w, h, d, solid, interior, mat = verify_voxbin(VOXELS_DIR / entry["file"], entry)
        print(
            f"[OK] {name:14s}  {w:2d}x{h:2d}x{d:2d}  "
            f"solid={solid:5d}  interior={interior:4d}  mat={mat}"
        )

    assert set(modules.keys()) == set(EXPECTED_MODULES), (
        f"Unexpected modules in catalog: {set(modules.keys()) ^ set(EXPECTED_MODULES)}"
    )
    print(f"[OK] catalog.json      ({len(modules)} modules, voxelSize={catalog['voxelSize']})")


def main() -> int:
    print("=== Verifying Drill GLBs ===")
    verify_models()
    print("\n=== Verifying Solid .voxbin Modules ===")
    verify_voxels()
    print("\nALL ASSET CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
