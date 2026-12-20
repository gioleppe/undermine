"""Parametric build123d CAD generator for UNDERMINE's 10 architectural modules.

All dimensions are authored in millimeters as exact multiples of VOXEL_MM (150 mm = 0.15 m),
with CAD +Z as UP and the bottom of every module resting on Z = 0.

Exports to tools/models/out/:
  - <name>.stl  (watertight CAD mesh in mm)
  - <name>.glb  (Three.js Y-up binary glTF in meters, via export_gltf)
"""

from __future__ import annotations

import math
from pathlib import Path

from build123d import (
    Align,
    Axis,
    Box,
    Color,
    Cylinder,
    Plane,
    Polygon,
    Pos,
    Rot,
    Unit,
    chamfer,
    export_gltf,
    export_stl,
    extrude,
    loft,
    make_face,
)

V = 150.0  # 1 voxel = 0.15 m = 150 mm

OUT_DIR = Path(__file__).resolve().parent / "out"

# Material IDs matching GDD Section 3
MAT_CONCRETE = 3
MAT_STONE = 4
MAT_KEYSTONE = 6

COL_CONCRETE = Color(0.62, 0.63, 0.61, 1.0)
COL_STONE = Color(0.42, 0.46, 0.50, 1.0)
COL_KEYSTONE = Color(0.92, 0.58, 0.10, 1.0)


def _zbox(wx: float, wy: float, hz: float, z0: float = 0.0, cx: float = 0.0, cy: float = 0.0):
    """Box centered on (cx, cy) with bottom face at z0 and height hz."""
    return Pos(cx, cy, z0 + hz * 0.5) * Box(wx, wy, hz)


def _frustum(w0x: float, w0y: float, w1x: float, w1y: float, hz: float, z0: float = 0.0, cx: float = 0.0, cy: float = 0.0):
    """Lofted rectangular frustum from z0 to z0 + hz."""
    p0 = Plane.XY.offset(z0)
    p1 = Plane.XY.offset(z0 + hz)
    f0 = p0 * Pos(cx, cy) * Polygon(
        (-w0x / 2, -w0y / 2), (w0x / 2, -w0y / 2), (w0x / 2, w0y / 2), (-w0x / 2, w0y / 2),
        align=None,
    )
    f1 = p1 * Pos(cx, cy) * Polygon(
        (-w1x / 2, -w1y / 2), (w1x / 2, -w1y / 2), (w1x / 2, w1y / 2), (-w1x / 2, w1y / 2),
        align=None,
    )
    return loft([make_face(f0), make_face(f1)])


def build_pillar_square():
    """10 x 24 x 10 voxels (1.50 x 3.60 x 1.50 m): chamfered brutalist square column."""
    base = _zbox(10 * V, 10 * V, 3 * V, 0)
    base_neck = _frustum(10 * V, 10 * V, 7 * V, 7 * V, 1.5 * V, 3 * V)
    shaft = _zbox(7 * V, 7 * V, 15 * V, 4.5 * V)
    # Chamfer vertical corners of the shaft for brutalist octagonal read
    shaft = chamfer(shaft.edges().filter_by(Axis.Z), 0.9 * V)
    cap_neck = _frustum(7 * V, 7 * V, 10 * V, 10 * V, 1.5 * V, 19.5 * V)
    cap = _zbox(10 * V, 10 * V, 3 * V, 21 * V)
    part = base + base_neck + shaft + cap_neck + cap
    part.color = COL_CONCRETE
    return part


def build_pillar_fluted():
    """10 x 24 x 10 voxels (1.50 x 3.60 x 1.50 m): fluted/ribbed column."""
    base = _zbox(10 * V, 10 * V, 3 * V, 0)
    ring_low = Pos(0, 0, 3.75 * V) * Cylinder(4.4 * V, 1.5 * V)
    shaft = Pos(0, 0, 12 * V) * Cylinder(4.1 * V, 15 * V)
    # Carve 8 vertical flutes around the shaft
    for i in range(8):
        ang = i * (2.0 * math.pi / 8.0)
        fx = math.cos(ang) * 4.35 * V
        fy = math.sin(ang) * 4.35 * V
        flute = Pos(fx, fy, 12 * V) * Cylinder(0.95 * V, 13.5 * V)
        shaft = shaft - flute
    ring_high = Pos(0, 0, 20.25 * V) * Cylinder(4.4 * V, 1.5 * V)
    cap = _zbox(10 * V, 10 * V, 3 * V, 21 * V)
    part = base + ring_low + shaft + ring_high + cap
    part.color = COL_CONCRETE
    return part


def build_arch_span():
    """28 x 18 x 10 voxels (4.20 x 2.70 x 1.50 m): semicircular concrete arch span."""
    total_w = 28 * V
    depth = 10 * V
    total_h = 18 * V
    arch_r = 9 * V          # 18 voxels wide opening
    spring_z = 5 * V        # crown at 14 V, leaving 4 V solid deck above

    body = _zbox(total_w, depth, total_h, 0)
    # Lower rectangular opening under spring line
    open_rect = _zbox(2 * arch_r, depth + 2 * V, spring_z + 0.1 * V, -0.1 * V)
    # Semicircular arch barrel vault
    open_cyl = Pos(0, 0, spring_z) * Rot(90, 0, 0) * Cylinder(arch_r, depth + 2 * V)
    body = body - open_rect - open_cyl

    # Subtle stepped cornice deck along the very top
    cornice = _zbox(total_w, depth, 2 * V, total_h - 2 * V)
    # Recessed spandrel pockets on front and back faces for brutalist relief
    for side in (-1, 1):
        for sx in (-1, 1):
            pocket = _zbox(4 * V, 1.2 * V, 5 * V, 10 * V, cx=sx * 11 * V, cy=side * (depth / 2))
            body = body - pocket

    part = body + cornice
    part.color = COL_CONCRETE
    return part


def build_beam_lintel():
    """28 x 8 x 8 voxels (4.20 x 1.20 x 1.20 m): heavy I/T-profiled concrete lintel beam."""
    length = 28 * V
    # Bottom flange
    bot_flange = _zbox(length, 6 * V, 2 * V, 0)
    # Narrow central web
    web = _zbox(length, 4 * V, 3.6 * V, 2 * V)
    # Wide top deck flange
    top_flange = _zbox(length, 8 * V, 2.4 * V, 5.6 * V)
    # End bearing corbel blocks (full width at both ends)
    end_l = _zbox(3.5 * V, 8 * V, 8 * V, 0, cx=-length / 2 + 1.75 * V)
    end_r = _zbox(3.5 * V, 8 * V, 8 * V, 0, cx=length / 2 - 1.75 * V)
    # Central stiffener rib
    mid_rib = _zbox(2.5 * V, 8 * V, 8 * V, 0, cx=0)

    part = bot_flange + web + top_flange + end_l + end_r + mid_rib
    part.color = COL_CONCRETE
    return part


def build_slab_ribbed():
    """24 x 6 x 24 voxels (3.60 x 0.90 x 3.60 m): coffered/ribbed structural floor slab."""
    size = 24 * V
    total_h = 6 * V
    deck_h = 2.6 * V
    rib_h = total_h - deck_h

    # Solid top deck
    deck = _zbox(size, size, deck_h, rib_h)
    # Deep underside coffer grid (4 ribs in X, 4 ribs in Y => 3x3 coffers)
    rib_thick = 2.8 * V
    part = deck
    positions = (-size / 2 + rib_thick / 2, -4 * V, 4 * V, size / 2 - rib_thick / 2)
    for px in positions:
        part = part + _zbox(rib_thick, size, rib_h, 0, cx=px)
    for py in positions:
        part = part + _zbox(size, rib_thick, rib_h, 0, cy=py)

    part.color = COL_CONCRETE
    return part


def build_wall_opening():
    """24 x 20 x 8 voxels (3.60 x 3.00 x 1.20 m): brutalist wall with recessed doorway opening."""
    w = 24 * V
    d = 8 * V
    h = 20 * V

    wall = _zbox(w, d, h, 0)
    # Central doorway through-opening
    door_w = 10 * V
    door_h = 14 * V
    door = _zbox(door_w, d + 2 * V, door_h + 0.1 * V, -0.1 * V)
    wall = wall - door

    # Recessed outer reveal frames on front & back faces
    for side in (-1, 1):
        reveal = _zbox(door_w + 3 * V, 1.5 * V, door_h + 1.5 * V, -0.1 * V, cy=side * (d / 2))
        wall = wall - reveal

    # Heavy projecting top lintel brow band
    brow = _zbox(w, d, 2.5 * V, h - 2.5 * V)
    part = wall + brow
    part.color = COL_CONCRETE
    return part


def build_buttress():
    """14 x 22 x 8 voxels (2.10 x 3.30 x 1.20 m): angled stepped structural wall buttress."""
    d = 8 * V
    back_x = -7 * V

    # Tier 1 (wide solid base: 14 V wide, 8 V tall)
    t1 = _zbox(14 * V, d, 8 * V, 0, cx=back_x + 7 * V)
    # Sloped cap 1
    cap1 = _frustum(14 * V, d, 10 * V, d, 1.5 * V, 8 * V, cx=back_x + 5 * V)
    # Actually keep back face flush by aligning vertices explicitly
    p_b1 = Plane.XY.offset(8 * V) * Polygon(
        (back_x, -d / 2), (back_x + 14 * V, -d / 2), (back_x + 14 * V, d / 2), (back_x, d / 2),
        align=None,
    )
    p_t1 = Plane.XY.offset(10 * V) * Polygon(
        (back_x, -d / 2), (back_x + 10 * V, -d / 2), (back_x + 10 * V, d / 2), (back_x, d / 2),
        align=None,
    )
    cap1 = loft([make_face(p_b1), make_face(p_t1)])

    # Tier 2 (mid: 10 V wide, 6 V tall)
    t2 = _zbox(10 * V, d, 6 * V, 10 * V, cx=back_x + 5 * V)
    p_b2 = Plane.XY.offset(16 * V) * Polygon(
        (back_x, -d / 2), (back_x + 10 * V, -d / 2), (back_x + 10 * V, d / 2), (back_x, d / 2),
        align=None,
    )
    p_t2 = Plane.XY.offset(18 * V) * Polygon(
        (back_x, -d / 2), (back_x + 6 * V, -d / 2), (back_x + 6 * V, d / 2), (back_x, d / 2),
        align=None,
    )
    cap2 = loft([make_face(p_b2), make_face(p_t2)])

    # Tier 3 (upper spine: 6 V wide, 4 V tall)
    t3 = _zbox(6 * V, d, 4 * V, 18 * V, cx=back_x + 3 * V)

    part = t1 + cap1 + t2 + cap2 + t3
    part.color = COL_CONCRETE
    return part


def build_keystone_cap():
    """10 x 10 x 10 voxels (1.50 x 1.50 x 1.50 m): tapered structural keystone wedge."""
    # Trapezoidal wedge wider at top (10 V) than bottom (6 V)
    wedge = _frustum(6 * V, 10 * V, 10 * V, 10 * V, 8 * V, 0)
    crown = _zbox(10 * V, 10 * V, 2 * V, 8 * V)
    part = wedge + crown

    # Subtle recessed hazard bands on front & back faces
    for side in (-1, 1):
        slot = _zbox(4 * V, 1.4 * V, 2.2 * V, 4.5 * V, cy=side * 5 * V)
        part = part - slot

    part.color = COL_KEYSTONE
    return part


def build_bunker_panel():
    """22 x 18 x 8 voxels (3.30 x 2.70 x 1.20 m): thick beveled bunker panel with embrasure."""
    w = 22 * V
    d = 8 * V
    h = 18 * V

    panel = _zbox(w, d, h, 0)
    # Bevel vertical outer edges
    panel = chamfer(panel.edges().filter_by(Axis.Z), 1.0 * V)

    # Central horizontal firing embrasure slit
    slit = _zbox(12 * V, d + 2 * V, 4 * V, 8 * V)
    panel = panel - slit

    # Outer splayed blast recess on front (+Y) face
    p_in = Plane.XZ.offset(d / 2 - 2.2 * V) * Polygon(
        (-6 * V, 8 * V), (6 * V, 8 * V), (6 * V, 12 * V), (-6 * V, 12 * V),
        align=None,
    )
    p_out = Plane.XZ.offset(d / 2 + 0.5 * V) * Polygon(
        (-8.5 * V, 6.2 * V), (8.5 * V, 6.2 * V), (8.5 * V, 13.8 * V), (-8.5 * V, 13.8 * V),
        align=None,
    )
    recess = loft([make_face(p_in), make_face(p_out)])
    panel = panel - recess

    # Corner structural tie bosses on front face
    for sx in (-1, 1):
        for sz in (3 * V, 15 * V):
            boss = _zbox(2.5 * V, 1.5 * V, 2.5 * V, sz - 1.25 * V, cx=sx * 8 * V, cy=d / 2 - 0.5 * V)
            panel = panel + boss

    panel.color = COL_CONCRETE
    return panel


def build_quarry_pier():
    """16 x 28 x 12 voxels (2.40 x 4.20 x 1.80 m): tapered viaduct pier with stepped plinth."""
    # Wide stepped foundation plinth
    plinth1 = _zbox(16 * V, 12 * V, 3 * V, 0)
    plinth2 = _zbox(14 * V, 10 * V, 2 * V, 3 * V)
    # Tapered battered shaft
    shaft = _frustum(12 * V, 9 * V, 10 * V, 7 * V, 17 * V, 5 * V)
    # Mid-height stone tie collar band
    band = _zbox(12.2 * V, 9.2 * V, 2 * V, 12 * V)
    # Flared bearing cap seat
    cap_neck = _frustum(10 * V, 7 * V, 14 * V, 10 * V, 2.5 * V, 22 * V)
    cap_seat = _zbox(14 * V, 10 * V, 3.5 * V, 24.5 * V)

    part = plinth1 + plinth2 + shaft + band + cap_neck + cap_seat
    part.color = COL_STONE
    return part


MODULES = [
    ("pillar_square", build_pillar_square, MAT_CONCRETE),
    ("pillar_fluted", build_pillar_fluted, MAT_CONCRETE),
    ("arch_span", build_arch_span, MAT_CONCRETE),
    ("beam_lintel", build_beam_lintel, MAT_CONCRETE),
    ("slab_ribbed", build_slab_ribbed, MAT_CONCRETE),
    ("wall_opening", build_wall_opening, MAT_CONCRETE),
    ("buttress", build_buttress, MAT_CONCRETE),
    ("keystone_cap", build_keystone_cap, MAT_KEYSTONE),
    ("bunker_panel", build_bunker_panel, MAT_CONCRETE),
    ("quarry_pier", build_quarry_pier, MAT_STONE),
]


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, builder, mat_id in MODULES:
        print(f"Building {name} (mat={mat_id})...")
        shape = builder()
        bb = shape.bounding_box()
        dims_v = (
            round(bb.size.X / V, 2),
            round(bb.size.Z / V, 2),
            round(bb.size.Y / V, 2),
        )
        stl_path = OUT_DIR / f"{name}.stl"
        glb_path = OUT_DIR / f"{name}.glb"
        export_stl(shape, str(stl_path), tolerance=1.0, angular_tolerance=0.2)
        export_gltf(shape, str(glb_path), unit=Unit.MM, binary=True, linear_deflection=2.0, angular_deflection=0.2)
        print(f"  CAD extents (voxels WxHxD): {dims_v}  stl={stl_path.stat().st_size:,}B  glb={glb_path.stat().st_size:,}B")


if __name__ == "__main__":
    main()
