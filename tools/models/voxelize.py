"""Solid build-time voxelizer for UNDERMINE architectural CAD modules.

Reads watertight .stl meshes from tools/models/out/<name>.stl (authored in mm with
CAD +Z as UP, bottom at Z = 0), maps CAD (X, Y, Z) -> voxel grid (X, Y_up, Z),
and samples every voxel center using exact mesh point-in-solid testing (+ 3D hole
fill fallback) to guarantee SOLID, watertight .voxbin stamps with NO hollow shells.

Binary format (.voxbin, little-endian):
  Bytes  0..3 : ASCII "VOXB"
  Byte   4    : uint8  version = 1
  Bytes  5..6 : uint16 LE width  (X)
  Bytes  7..8 : uint16 LE height (Y, up, y=0 is bottom)
  Bytes  9..10: uint16 LE depth  (Z)
  Byte  11    : uint8  flags = 0
  Bytes 12..  : width * height * depth uint8 material IDs
                indexed as: x + z * width + y * width * depth
"""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import numpy as np
import trimesh
from scipy import ndimage

VOXEL_SIZE_M = 0.15
VOXEL_SIZE_MM = VOXEL_SIZE_M * 1000.0

REPO_ROOT = Path(__file__).resolve().parents[2]
IN_DIR = Path(__file__).resolve().parent / "out"
OUT_DIR = REPO_ROOT / "public" / "voxels"

# Module list and default material IDs (GDD Section 3)
# 0=Air, 2=Sandstone, 3=Concrete, 4=Stone, 6=Keystone
MODULE_MATERIALS: list[tuple[str, int]] = [
    ("pillar_square", 3),
    ("pillar_fluted", 3),
    ("arch_span", 3),
    ("beam_lintel", 3),
    ("slab_ribbed", 3),
    ("wall_opening", 3),
    ("buttress", 3),
    ("keystone_cap", 6),
    ("bunker_panel", 3),
    ("quarry_pier", 4),
]


def _load_mesh_y_up_meters(stl_path: Path) -> trimesh.Trimesh:
    """Load CAD .stl (mm, Z-up) and convert to glTF/Three.js (meters, Y-up)."""
    mesh = trimesh.load_mesh(stl_path, force="mesh")
    if not isinstance(mesh, trimesh.Trimesh):
        raise ValueError(f"Expected Trimesh from {stl_path}, got {type(mesh)}")

    # Clean duplicate verts / fix winding before containment checks
    mesh.merge_vertices()
    mesh.update_faces(mesh.unique_faces())
    mesh.update_faces(mesh.nondegenerate_faces())
    mesh.fix_normals()

    # CAD (X, Y, Z) mm -> Three.js (X, Z, -Y) meters
    verts = mesh.vertices.astype(np.float64)
    y_up = np.empty_like(verts)
    y_up[:, 0] = verts[:, 0] / 1000.0
    y_up[:, 1] = verts[:, 2] / 1000.0
    y_up[:, 2] = -verts[:, 1] / 1000.0
    mesh.vertices = y_up
    mesh.process(validate=True)
    return mesh


def _raycast_contains(mesh: trimesh.Trimesh, points: np.ndarray) -> np.ndarray:
    """Robust solid containment test for a batch of 3D points.

    Uses trimesh's ray-intersection parity along +X, +Y, +Z with a slight
    jitter to avoid hitting triangle edges/vertices, and takes majority vote.
    """
    n = len(points)
    votes = np.zeros(n, dtype=np.int32)
    intersector = trimesh.ray.ray_triangle.RayMeshIntersector(mesh)

    # Three orthogonal ray directions with tiny irrational offset to avoid edge hits
    directions = [
        np.array([1.0, 1.37e-4, 2.11e-4]),
        np.array([1.93e-4, 1.0, 1.13e-4]),
        np.array([2.29e-4, 1.49e-4, 1.0]),
    ]
    for d in directions:
        d = d / np.linalg.norm(d)
        ray_dirs = np.broadcast_to(d, (n, 3)).copy()
        _, index_ray, _ = intersector.intersects_location(
            ray_origins=points,
            ray_directions=ray_dirs,
            multiple_hits=True,
        )
        if len(index_ray) > 0:
            counts = np.bincount(index_ray, minlength=n)
            votes += (counts & 1)

    return votes >= 2


def voxelize_solid(mesh: trimesh.Trimesh, voxel_size: float = VOXEL_SIZE_M) -> np.ndarray:
    """Voxelize mesh into a 3D boolean array shaped (height_Y, depth_Z, width_X).

    Indexing matches the .voxbin linear order: x + z * width + y * width * depth.
    """
    bmin, bmax = mesh.bounds
    size = bmax - bmin

    # Snap outer grid dimensions to nearest voxel multiple (at least 1)
    width = max(1, int(round(size[0] / voxel_size)))
    height = max(1, int(round(size[1] / voxel_size)))
    depth = max(1, int(round(size[2] / voxel_size)))

    # Handle slight overhangs (e.g. bunker_panel bosses at 8.25 voxels) cleanly
    # by centering the voxel sampling lattice over the mesh bounding box.
    origin = 0.5 * (bmin + bmax) - 0.5 * np.array([width, height, depth]) * voxel_size

    xs = origin[0] + (np.arange(width, dtype=np.float64) + 0.5) * voxel_size
    ys = origin[1] + (np.arange(height, dtype=np.float64) + 0.5) * voxel_size
    zs = origin[2] + (np.arange(depth, dtype=np.float64) + 0.5) * voxel_size

    # Build grid in (y, z, x) order so flattening matches x + z*W + y*W*D
    gy, gz, gx = np.meshgrid(ys, zs, xs, indexing="ij")
    pts = np.stack([gx.ravel(), gy.ravel(), gz.ravel()], axis=1)

    # Exact multi-axis parity containment
    inside = _raycast_contains(mesh, pts)
    grid = inside.reshape((height, depth, width))

    # Safety: fill any closed interior cavities (through-openings stay open!)
    grid = ndimage.binary_fill_holes(grid)

    return grid.astype(bool)


def write_voxbin(path: Path, grid_y_z_x: np.ndarray, material_id: int) -> int:
    """Write a solid .voxbin file and return the solid voxel count."""
    height, depth, width = grid_y_z_x.shape
    voxels = np.where(grid_y_z_x, material_id, 0).astype(np.uint8)
    solid_count = int(np.count_nonzero(voxels))

    header = struct.pack("<4sBHHHB", b"VOXB", 1, width, height, depth, 0)
    assert len(header) == 12
    path.write_bytes(header + voxels.tobytes(order="C"))
    return solid_count


def count_interior_solid(grid_y_z_x: np.ndarray) -> int:
    """Count solid voxels whose all 6 orthogonal neighbors are also solid."""
    h, d, w = grid_y_z_x.shape
    if h < 3 or d < 3 or w < 3:
        return 0
    inner = (
        grid_y_z_x[1:-1, 1:-1, 1:-1]
        & grid_y_z_x[:-2, 1:-1, 1:-1]
        & grid_y_z_x[2:, 1:-1, 1:-1]
        & grid_y_z_x[1:-1, :-2, 1:-1]
        & grid_y_z_x[1:-1, 2:, 1:-1]
        & grid_y_z_x[1:-1, 1:-1, :-2]
        & grid_y_z_x[1:-1, 1:-1, 2:]
    )
    return int(np.count_nonzero(inner))


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    catalog_modules: dict[str, dict] = {}

    print(f"Voxelizing {len(MODULE_MATERIALS)} modules at voxelSize={VOXEL_SIZE_M} m...")
    for name, mat_id in MODULE_MATERIALS:
        stl_path = IN_DIR / f"{name}.stl"
        if not stl_path.is_file():
            raise FileNotFoundError(f"Missing STL: {stl_path} (run build_modules.py first)")

        mesh = _load_mesh_y_up_meters(stl_path)
        grid = voxelize_solid(mesh, VOXEL_SIZE_M)
        h, d, w = grid.shape
        out_path = OUT_DIR / f"{name}.voxbin"
        solid_count = write_voxbin(out_path, grid, mat_id)
        interior_count = count_interior_solid(grid)
        fill_pct = 100.0 * solid_count / (w * h * d)

        catalog_modules[name] = {
            "file": f"{name}.voxbin",
            "width": int(w),
            "height": int(h),
            "depth": int(d),
            "solidCount": solid_count,
            "defaultMaterial": int(mat_id),
        }
        print(
            f"  {name:14s}  {w:2d}x{h:2d}x{d:2d}  "
            f"solid={solid_count:5d} ({fill_pct:4.1f}%)  "
            f"interior={interior_count:4d}  mat={mat_id}  watertight={mesh.is_watertight}"
        )

    catalog = {
        "version": 1,
        "voxelSize": VOXEL_SIZE_M,
        "modules": catalog_modules,
    }
    catalog_path = OUT_DIR / "catalog.json"
    catalog_path.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {catalog_path}")


if __name__ == "__main__":
    main()
