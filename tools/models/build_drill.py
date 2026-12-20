"""Parametric build123d CAD generator for UNDERMINE's rotary hammer drill.

Authoring convention (CAD millimeters, right-handed Z-up):
  +X -> right   (glTF +X)
  +Y -> forward (glTF -Z)
  +Z -> up      (glTF +Y)

build123d's export_gltf(..., unit=Unit.MM, binary=True) converts mm -> meters
and maps CAD (X, Y, Z) -> glTF (X, Z, -Y), so the exported drill sits centered
at X=0 and points cleanly along -Z in Three.js.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from build123d import (
    Align,
    Axis,
    Box,
    Color,
    Compound,
    Cylinder,
    Helix,
    Plane,
    Polygon,
    Pos,
    Rot,
    Unit,
    Wire,
    chamfer,
    export_gltf,
    extrude,
    fillet,
    make_face,
    sweep,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "public" / "models"

# Shared mating coordinates (CAD mm, along +Y forward axis)
CHUCK_ORIGIN_Y_MM = 185.0  # front of gearbox nose collar
BIT_ORIGIN_Y_MM = 258.0    # recessed slightly inside chuck jaws
BIT_LENGTH_MM = 265.0      # auger + carbide tip length

# Industrial color palette
COL_YELLOW = Color(0.86, 0.56, 0.08, 1.0)
COL_CHARCOAL = Color(0.16, 0.18, 0.20, 1.0)
COL_DARK_METAL = Color(0.24, 0.27, 0.30, 1.0)
COL_STEEL = Color(0.72, 0.75, 0.78, 1.0)
COL_CARBIDE = Color(0.28, 0.26, 0.24, 1.0)
COL_RUBBER = Color(0.10, 0.11, 0.12, 1.0)
COL_LENS = Color(0.95, 0.96, 0.85, 1.0)
COL_TRIGGER = Color(0.78, 0.16, 0.12, 1.0)


def _rounded_box(w: float, d: float, h: float, r: float):
    b = Box(w, d, h)
    try:
        return fillet(b.edges(), r)
    except Exception:
        return b


def build_drill_body() -> Compound:
    """Ergonomic industrial SDS-plus rotary hammer drill body (no chuck/bit)."""
    parts = []

    # 1. Main motor housing (yellow polymer shell, rear -Y to mid +Y)
    motor = Pos(0, -10, 0) * _rounded_box(84, 185, 86, 10)
    # Tapered rear cap
    rear_cap = Pos(0, -106, 0) * _rounded_box(76, 36, 78, 8)
    # Top hammer-mechanism hump
    top_hump = Pos(0, 18, 42) * _rounded_box(70, 130, 32, 7)

    yellow_shell = motor + rear_cap + top_hump
    yellow_shell.color = COL_YELLOW
    parts.append(yellow_shell)

    # 2. Dark cast-magnesium front gearbox housing & collar snout
    gearbox = Pos(0, 105, 6) * _rounded_box(78, 86, 78, 8)
    # Cylindrical bearing barrel pointing along +Y (glTF -Z)
    snout = Pos(0, 160, 0) * Rot(-90, 0, 0) * Cylinder(33, 50, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    # Front dust collar ring at y = 185 mm (mating face for chuck)
    front_collar = Pos(0, 180, 0) * Rot(-90, 0, 0) * Cylinder(29, 12, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    # Mode selector dial on left side (-X) of gearbox
    dial = Pos(-42, 96, 10) * Rot(0, 90, 0) * Cylinder(16, 10, align=(Align.CENTER, Align.CENTER, Align.CENTER))

    gear_part = gearbox + snout + front_collar + dial
    gear_part.color = COL_DARK_METAL
    parts.append(gear_part)

    # 3. Side cooling vent ribs on both flanks of motor housing
    ribs = None
    for side in (-1, 1):
        for i in range(6):
            ry = -68 + i * 20
            rib = Pos(side * 42.5, ry, 0) * Box(5, 8, 56)
            ribs = rib if ribs is None else ribs + rib
    # Rear intake louvers
    for i in range(4):
        rz = -22 + i * 15
        louver = Pos(0, -125, rz) * Box(52, 4, 6)
        ribs = louver if ribs is None else ribs + louver
    ribs.color = COL_CHARCOAL
    parts.append(ribs)

    # 4. Top overmold rubber bumper & sight rail
    top_pad = Pos(0, 18, 59) * _rounded_box(48, 106, 8, 3)
    top_pad.color = COL_RUBBER
    parts.append(top_pad)

    # 5. Rear ergonomic pistol grip (angled backward slightly)
    grip_core = Pos(0, -78, -92) * Rot(-14, 0, 0) * _rounded_box(46, 56, 132, 9)
    grip_core.color = COL_YELLOW
    parts.append(grip_core)

    grip_overmold = Pos(0, -101, -92) * Rot(-14, 0, 0) * _rounded_box(48, 16, 118, 5)
    grip_overmold.color = COL_RUBBER
    parts.append(grip_overmold)

    # Guard web connecting grip bottom to forward belly
    web = Pos(0, -34, -52) * Box(30, 86, 18)
    web.color = COL_CHARCOAL
    parts.append(web)

    # Variable-speed red trigger
    trigger = Pos(0, -45, -62) * Rot(-14, 0, 0) * _rounded_box(22, 18, 32, 3)
    trigger.color = COL_TRIGGER
    parts.append(trigger)

    # 6. Slide-on heavy industrial battery pack at grip base
    batt_base = Pos(0, -82, -168) * _rounded_box(76, 118, 48, 6)
    batt_base.color = COL_CHARCOAL
    parts.append(batt_base)

    batt_stripe = Pos(0, -82, -148) * _rounded_box(79, 86, 10, 2)
    batt_stripe.color = COL_YELLOW
    parts.append(batt_stripe)

    # 7. Auxiliary side handle extending left (-X) and slightly down
    clamp = Pos(0, 148, 0) * Rot(-90, 0, 0) * Cylinder(36, 20, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    side_arm = Pos(-62, 148, -22) * Rot(0, 68, 0) * Cylinder(14, 88, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    side_grip = Pos(-98, 148, -36) * Rot(0, 68, 0) * Cylinder(18, 92, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    aux_handle = clamp + side_arm + side_grip
    aux_handle.color = COL_RUBBER
    parts.append(aux_handle)

    # 8. Depth-stop rod holder bracket (top-left of clamp)
    rod_boss = Pos(-28, 148, 30) * Rot(-90, 0, 0) * Cylinder(8, 22, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    rod_boss.color = COL_STEEL
    parts.append(rod_boss)

    # 9. LED worklight bezel underneath the front snout
    led_bezel = Pos(0, 128, -42) * _rounded_box(36, 28, 24, 4)
    led_bezel.color = COL_CHARCOAL
    parts.append(led_bezel)

    led_lens = Pos(0, 142, -42) * Rot(-90, 0, 0) * Cylinder(8.5, 4, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    led_lens.color = COL_LENS
    parts.append(led_lens)

    # 10. Yellow-trimmed collar emblem strip on top of gearbox
    emblem = Pos(0, 102, 46) * _rounded_box(42, 46, 4, 1)
    emblem.color = COL_YELLOW
    parts.append(emblem)

    body = Compound(children=parts)
    body.label = "drill_body"
    return body


def build_drill_chuck() -> Compound:
    """Knurled SDS-plus chuck collar centered at (0, 0, 0), extending along +Y (glTF -Z)."""
    parts = []

    # Rear steel flange at y = 0..16
    flange = Pos(0, 8, 0) * Rot(-90, 0, 0) * Cylinder(26, 16, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    # Main tapered sleeve body y = 16..76
    sleeve = Pos(0, 46, 0) * Rot(-90, 0, 0) * Cylinder(24, 60, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    # Front tapered nose collar y = 76..95
    nose = Pos(0, 85, 0) * Rot(-90, 0, 0) * Cylinder(17, 19, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    nose_chamfered = chamfer(nose.edges().sort_by(Axis.Y)[-1:], 3.0)

    steel_core = flange + sleeve + nose_chamfered

    # 16 axial knurling ribs around the locking sleeve
    knurls = None
    for i in range(16):
        ang = (2.0 * math.pi * i) / 16.0
        kx = math.cos(ang) * 23.5
        kz = math.sin(ang) * 23.5
        rib = Pos(kx, 46, kz) * Rot(0, -math.degrees(ang), 0) * Box(4.5, 44, 3.2)
        knurls = rib if knurls is None else knurls + rib

    sleeve_body = steel_core + knurls
    sleeve_body.color = COL_CHARCOAL
    parts.append(sleeve_body)

    # Yellow quick-release indicator ring
    ring = Pos(0, 22, 0) * Rot(-90, 0, 0) * Cylinder(26.5, 7, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    ring.color = COL_YELLOW
    parts.append(ring)

    # Bright steel front dust boot lip
    tip_ring = Pos(0, 94, 0) * Rot(-90, 0, 0) * Cylinder(14.5, 6, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    tip_ring.color = COL_STEEL
    parts.append(tip_ring)

    chuck = Compound(children=parts)
    chuck.label = "drill_chuck"
    return chuck


def build_drill_bit() -> Compound:
    """Fluted SDS masonry auger drill bit centered at (0, 0, 0), pointing along +Y (glTF -Z)."""
    parts = []

    bit_len = BIT_LENGTH_MM
    shank_len = 52.0
    flute_len = 198.0
    tip_y = bit_len

    # Core shaft (slightly slimmer inside flutes)
    shank = Pos(0, shank_len / 2.0, 0) * Rot(-90, 0, 0) * Cylinder(
        7.5, shank_len, align=(Align.CENTER, Align.CENTER, Align.CENTER)
    )
    core = Pos(0, shank_len + flute_len / 2.0, 0) * Rot(-90, 0, 0) * Cylinder(
        5.8, flute_len, align=(Align.CENTER, Align.CENTER, Align.CENTER)
    )

    # Twin helical auger lands swept smoothly along +Y using build123d Helix
    helix_pitch = 42.0
    auger_parts = shank + core
    for phase_deg in (0.0, 180.0):
        # Helix defaults along +Z; rotate so it spirals along +Y
        helix_edge = Helix(pitch=helix_pitch, height=flute_len, radius=7.0, center=(0, 0, 0))
        helix_edge = Rot(-90, 0, 0) * Rot(0, 0, phase_deg) * helix_edge
        helix_edge = Pos(0, shank_len, 0) * helix_edge
        wire = Wire([helix_edge])

        start_pt = wire @ 0
        start_tan = wire % 0
        profile_plane = Plane(origin=start_pt, z_dir=start_tan)
        profile = profile_plane * Polygon(
            (-2.4, -3.6),
            (2.4, -3.6),
            (3.4, 3.0),
            (-3.4, 3.0),
            align=None,
        )
        rib = sweep(make_face(profile), path=wire, is_frenet=True)
        auger_parts = auger_parts + rib

    auger_parts.color = COL_STEEL
    parts.append(auger_parts)

    # Cross-chisel tungsten carbide tip at the nose
    cone_tip = Pos(0, tip_y - 10, 0) * Rot(-90, 0, 0) * Cylinder(
        10.2, 16, align=(Align.CENTER, Align.CENTER, Align.CENTER)
    )
    # Four-facet chisel cross blades
    blade1 = Pos(0, tip_y - 6, 0) * Rot(0, 0, 0) * Box(21.0, 11.0, 4.2)
    blade2 = Pos(0, tip_y - 6, 0) * Rot(0, 90, 0) * Box(21.0, 11.0, 4.2)
    # Pointed tip cap
    point = Pos(0, tip_y - 1.5, 0) * Rot(-90, 0, 0) * Cylinder(
        6.0, 6.0, align=(Align.CENTER, Align.CENTER, Align.CENTER)
    )
    carbide = cone_tip + blade1 + blade2 + point
    carbide.color = COL_CARBIDE
    parts.append(carbide)

    bit = Compound(children=parts)
    bit.label = "drill_bit"
    return bit


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("Building drill_body...")
    body = build_drill_body()
    body_path = OUT_DIR / "drill_body.glb"
    export_gltf(body, str(body_path), unit=Unit.MM, binary=True, linear_deflection=0.6, angular_deflection=0.2)
    print(f"  wrote {body_path} ({body_path.stat().st_size:,} bytes)")

    print("Building drill_chuck...")
    chuck = build_drill_chuck()
    chuck_path = OUT_DIR / "drill_chuck.glb"
    export_gltf(chuck, str(chuck_path), unit=Unit.MM, binary=True, linear_deflection=0.4, angular_deflection=0.18)
    print(f"  wrote {chuck_path} ({chuck_path.stat().st_size:,} bytes)")

    print("Building drill_bit...")
    bit = build_drill_bit()
    bit_path = OUT_DIR / "drill_bit.glb"
    export_gltf(bit, str(bit_path), unit=Unit.MM, binary=True, linear_deflection=0.4, angular_deflection=0.22)
    print(f"  wrote {bit_path} ({bit_path.stat().st_size:,} bytes)")

    # CAD +Y (mm) -> glTF -Z (meters)
    manifest = {
        "body": "drill_body.glb",
        "chuck": "drill_chuck.glb",
        "bit": "drill_bit.glb",
        "chuckOffset": [0.0, 0.0, round(-CHUCK_ORIGIN_Y_MM / 1000.0, 4)],
        "bitOffset": [0.0, 0.0, round(-BIT_ORIGIN_Y_MM / 1000.0, 4)],
        "tipOffset": [0.0, 0.0, round(-(BIT_ORIGIN_Y_MM + BIT_LENGTH_MM) / 1000.0, 4)],
    }
    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"  wrote {manifest_path}")
    print("Manifest:", json.dumps(manifest))


if __name__ == "__main__":
    main()
