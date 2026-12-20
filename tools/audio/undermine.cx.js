// UNDERMINE — Procedural Game Audio Source (compiled with uilianks/chirp)
// Build via: node tools/audio/build_audio.mjs

// ---------------------------------------------------------------------------
// SEAMLESS LOOPS
// ---------------------------------------------------------------------------

// Electric rotary hammer drill idle: low motor hum + slight mechanical whir
sfx("drill_idle", { dur: 2.0, loop: true, vol: 0.55, fx: [limiter({ ceiling: 0.72 })] },
  // 60 Hz motor fundamental + subtle 120 Hz & 180 Hz harmonics
  tone({ wave: "sine", freq: 60, dur: 2.0, env: [0, 0, 1, 0], vol: 0.42 }),
  tone({ wave: "triangle", freq: 120, dur: 2.0, env: [0, 0, 1, 0], vol: 0.16, tremolo: { rate: 1.5, depth: 0.12 } }),
  tone({ wave: "saw", freq: 180, dur: 2.0, env: [0, 0, 1, 0], vol: 0.08, filter: { type: "lp", cutoff: 420, q: 1.0 } }),
  // Mechanical fan / brush whir
  noise({ color: "pink", dur: 2.0, env: [0, 0, 1, 0], vol: 0.14, tremolo: { rate: 2.0, depth: 0.25 }, filter: { type: "bp", cutoff: 880, q: 2.2 } }),
  // Faint armature buzz
  noise({ color: "brown", dur: 2.0, env: [0, 0, 1, 0], vol: 0.12, filter: { type: "lp", cutoff: 260, q: 0.8 } })
)

// Heavy rotary hammer drill under load: grinding + 12 Hz percussive impacts
// Designed to be pitch/filter modulated in Web Audio by material hardness.
sfx("drill_load", { dur: 1.0, loop: true, vol: 0.72, fx: [drive({ amount: 1.35 }), limiter({ ceiling: 0.78 })] },
  // Bogged-down motor growl
  tone({ wave: "saw", freq: 86, dur: 1.0, env: [0, 0, 1, 0], vol: 0.28, tremolo: { rate: 12, depth: 0.22 }, filter: { type: "lp", cutoff: 760, q: 1.2 } }),
  tone({ wave: "square", freq: 129, duty: 0.35, dur: 1.0, env: [0, 0, 1, 0], vol: 0.10, filter: { type: "lp", cutoff: 620, q: 0.9 } }),
  // Continuous abrasive rock grind bed
  noise({ color: "pink", dur: 1.0, env: [0, 0, 1, 0], vol: 0.28, filter: { type: "bp", cutoff: 1450, q: 1.0 } }),
  noise({ color: "brown", dur: 1.0, env: [0, 0, 1, 0], vol: 0.32, filter: { type: "lp", cutoff: 180, q: 0.7 } }),
  // 12 evenly spaced hammer-piston impacts across 1.0 s
  Array.from({ length: 12 }, (_, i) =>
    at(i / 12,
      tone({ wave: "sine", freq: 155, to: 68, slide: 0.04, dur: 0.045, env: [0.001, 0.03, 0, 0.02], vol: 0.28 }),
      noise({ color: "white", dur: 0.028, env: [0.001, 0.018, 0, 0.012], vol: 0.22, filter: { type: "bp", cutoff: 2100 + (i % 3) * 280, q: 1.6 } })
    )
  )
)

// Open brutalist quarry wind / air ambience
sfx("quarry_wind", { dur: 8.0, loop: true, vol: 0.65, fx: [reverb({ size: 0.75, damp: 0.55, mix: 0.22 }), limiter({ ceiling: 0.72 })] },
  // Low open-air pressure bed
  noise({ color: "brown", dur: 8.0, env: [0, 0, 1, 0], vol: 0.34, tremolo: { rate: 0.125, depth: 0.35 }, filter: { type: "lp", cutoff: 135, q: 0.7 } }),
  // Sweeping quarry breeze
  noise({ color: "pink", dur: 8.0, env: [0, 0, 1, 0], vol: 0.22, tremolo: { rate: 0.25, depth: 0.45 }, filter: { type: "bp", cutoff: 380, q: 0.9 } }),
  // Distant cold draft whistle
  noise({ color: "white", dur: 8.0, env: [0, 0, 1, 0], vol: 0.06, tremolo: { rate: 0.125, depth: 0.55 }, filter: { type: "bp", cutoff: 1120, q: 2.0 }, pan: 0.25 }),
  // Subtle wide-stereo counter breeze
  noise({ color: "pink", dur: 8.0, env: [0, 0, 1, 0], vol: 0.10, tremolo: { rate: 0.375, depth: 0.4 }, filter: { type: "bp", cutoff: 560, q: 1.2 }, pan: -0.35 })
)

// Subtle, low industrial rhythmic groove loop
inst("ind_bass", { wave: "fm", fm: { ratio: 0.5, index: 1.6, decay: 0.16 }, env: [0.006, 0.14, 0.35, 0.08], vol: 0.42, filter: { type: "lp", cutoff: 360, q: 1.1 } })
inst("ind_drone", { wave: "triangle", env: [0.12, 0.3, 0.55, 0.25], vol: 0.14, filter: { type: "lp", cutoff: 280, q: 0.8 } })
inst("ind_kick", (_freq, _dur, accent) => [
  tone({ wave: "sine", freq: accent ? 92 : 84, to: 36, slide: 0.11, dur: 0.16, env: [0.002, 0.11, 0, 0.06], vol: accent ? 0.58 : 0.46 }),
  noise({ color: "brown", dur: 0.05, env: [0.001, 0.035, 0, 0.02], vol: 0.18, filter: { type: "lp", cutoff: 260 } })
])
inst("ind_tick", (_freq, _dur, accent) => [
  noise({ color: "white", dur: 0.024, env: [0.001, 0.015, 0, 0.012], vol: accent ? 0.14 : 0.08, filter: { type: "bp", cutoff: 3600, q: 2.2 } })
])
inst("ind_metal", (_freq, _dur, accent) => [
  tone({ wave: "fm", freq: accent ? 540 : 480, fm: { ratio: 2.71, index: 2.2, decay: 0.06 }, dur: 0.09, env: [0.001, 0.06, 0, 0.05], vol: accent ? 0.12 : 0.08, pan: 0.22 })
])

song("music_groove", { bpm: 92, bars: 4, loop: true, vol: 0.62, fx: [reverb({ size: 0.55, damp: 0.5, mix: 0.18 }), limiter({ ceiling: 0.74 })] },
  track("ind_bass",
    "D2 . . . . . D2 . F2 . . . D2 . C2 . | " +
    "D2 . . . . . D2 . Eb2 . . . D2 . . . | " +
    "D2 . . . . . D2 . G2 . . . F2 . . . | " +
    "D2 . . . . . C2 . D2 . . . A1 . . ."
  ),
  track("ind_drone",
    "D2+A2 - - - - - - - - - - - - - - - | " +
    "D2+A2 - - - - - - - - - - - - - - - | " +
    "C2+G2 - - - - - - - - - - - - - - - | " +
    "D2+A2 - - - - - - - - - - - - - - -"
  ),
  track("ind_kick",
    "X . . . . . . . x . . . . . x . | " +
    "X . . . . . . . x . . . . . . . | " +
    "X . . . . . . . x . . . . . x . | " +
    "X . . . . . . . x . . . x . . ."
  ),
  track("ind_tick",
    ". . x . . . x . . . x . . . x . | " +
    ". . x . . . x . . . X . . . x . | " +
    ". . x . . . x . . . x . . . x . | " +
    ". . x . . . x . . . x . . x . ."
  ),
  track("ind_metal",
    ". . . . . . . . . . . . x . . . | " +
    ". . . . . . . . . . . . . . x . | " +
    ". . . . x . . . . . . . X . . . | " +
    ". . . . . . . . . . . . . . . ."
  )
)

// ---------------------------------------------------------------------------
// SFX SPRITE BANK
// ---------------------------------------------------------------------------

// 1. chip_sandstone: crumbly low dusty break
sfx("chip_sandstone", { vol: 0.78, fx: [limiter({ ceiling: 0.78 })] },
  noise({ color: "brown", dur: 0.16, env: [0.002, 0.08, 0.15, 0.08], vol: 0.65, filter: { type: "lp", from: 1100, to: 220, q: 0.8 } }),
  noise({ color: "pink", dur: 0.19, env: [0.004, 0.09, 0.1, 0.09], vol: 0.36, filter: { type: "bp", from: 920, to: 420, q: 1.0 } }),
  tone({ wave: "sine", freq: 115, to: 58, slide: 0.08, dur: 0.09, env: [0.002, 0.06, 0, 0.03], vol: 0.38 }),
  // Trailing soft pebble crumble
  at(0.08, noise({ color: "brown", dur: 0.07, env: [0.002, 0.04, 0, 0.03], vol: 0.28, filter: { type: "bp", cutoff: 640, q: 1.3 }, pan: -0.18 })),
  at(0.13, noise({ color: "pink", dur: 0.06, env: [0.002, 0.035, 0, 0.025], vol: 0.20, filter: { type: "bp", cutoff: 820, q: 1.4 }, pan: 0.2 }))
)

// 2. chip_concrete: gritty angular chip
sfx("chip_concrete", { vol: 0.78, fx: [drive({ amount: 1.3 }), limiter({ ceiling: 0.78 })] },
  noise({ color: "white", dur: 0.09, env: [0.001, 0.045, 0.08, 0.04], vol: 0.45, filter: { type: "bp", from: 2250, to: 680, q: 1.4 } }),
  noise({ color: "pink", dur: 0.15, env: [0.001, 0.07, 0.05, 0.06], vol: 0.42, filter: { type: "lp", from: 1900, to: 380, q: 0.9 } }),
  tone({ wave: "sine", freq: 168, to: 74, slide: 0.065, dur: 0.08, env: [0.001, 0.055, 0, 0.03], vol: 0.46 }),
  at(0.06, noise({ color: "white", dur: 0.055, env: [0.001, 0.03, 0, 0.025], vol: 0.24, filter: { type: "bp", cutoff: 1750, q: 1.8 }, pan: 0.16 }))
)

// 3. chip_stone: sharp heavy slate crunch
sfx("chip_stone", { vol: 0.80, fx: [drive({ amount: 1.5 }), limiter({ ceiling: 0.78 })] },
  // Hard crisp slate fracture transient
  noise({ color: "white", dur: 0.065, env: [0.001, 0.03, 0, 0.03], vol: 0.46, filter: { type: "hp", cutoff: 1850 } }),
  noise({ color: "white", dur: 0.13, env: [0.001, 0.06, 0.06, 0.05], vol: 0.36, filter: { type: "bp", from: 2900, to: 850, q: 1.6 } }),
  // Heavy slate body
  tone({ wave: "sine", freq: 132, to: 50, slide: 0.09, dur: 0.11, env: [0.001, 0.08, 0, 0.04], vol: 0.56 }),
  noise({ color: "brown", dur: 0.18, env: [0.002, 0.09, 0.08, 0.07], vol: 0.48, filter: { type: "lp", from: 980, to: 200, q: 0.9 } }),
  // Secondary sharp flake snap
  at(0.095, noise({ color: "white", dur: 0.05, env: [0.001, 0.028, 0, 0.02], vol: 0.24, filter: { type: "bp", cutoff: 3200, q: 2.0 }, pan: -0.2 }))
)

// 4. rebar_ping: high metallic ting / spark impact
sfx("rebar_ping", { vol: 0.76, fx: [limiter({ ceiling: 0.78 })] },
  // Metallic inharmonic FM ping
  tone({ wave: "fm", freq: 1620, fm: { ratio: 2.76, index: 3.1, decay: 0.14 }, dur: 0.32, env: [0.001, 0.16, 0.06, 0.12], vol: 0.44 }),
  // High ring partials
  tone({ wave: "sine", freq: 2480, dur: 0.24, env: [0.001, 0.12, 0, 0.08], vol: 0.22, pan: 0.12 }),
  tone({ wave: "sine", freq: 3920, dur: 0.14, env: [0.001, 0.07, 0, 0.05], vol: 0.14, pan: -0.14 }),
  // Crisp impact click & spark sizzle
  noise({ color: "white", dur: 0.045, env: [0.001, 0.022, 0, 0.018], vol: 0.32, filter: { type: "hp", cutoff: 4600 } }),
  tone({ wave: "triangle", freq: 620, to: 280, slide: 0.025, dur: 0.035, env: [0.001, 0.02, 0, 0.015], vol: 0.25 })
)

// 5. stress_creak: ominous structural concrete groan/crack (~0.4-0.6s)
sfx("stress_creak", { dur: 0.54, vol: 0.80, fx: [drive({ amount: 1.35 }), limiter({ ceiling: 0.78 })] },
  // Low straining structural groan
  tone({ wave: "saw", freq: 94, to: 62, slide: 0.46, dur: 0.48, env: [0.05, 0.18, 0.55, 0.08], vol: 0.28, vibrato: { rate: 9.5, depth: 0.45, delay: 0.04 }, filter: { type: "bp", from: 260, to: 140, q: 2.2 } }),
  tone({ wave: "fm", freq: 138, to: 88, slide: 0.42, fm: { ratio: 1.41, index: 2.4, decay: 0.38 }, dur: 0.46, env: [0.04, 0.16, 0.42, 0.09], vol: 0.24 }),
  // Grinding concrete friction
  noise({ color: "pink", dur: 0.44, env: [0.04, 0.2, 0.35, 0.08], vol: 0.30, filter: { type: "bp", from: 480, to: 840, q: 2.4 } }),
  // Internal micro-fracture snaps
  at(0.24, noise({ color: "white", dur: 0.04, env: [0.001, 0.02, 0, 0.015], vol: 0.36, filter: { type: "bp", cutoff: 1900, q: 1.6 } })),
  at(0.39,
    noise({ color: "white", dur: 0.055, env: [0.001, 0.028, 0, 0.02], vol: 0.46, filter: { type: "bp", cutoff: 1450, q: 1.4 } }),
    tone({ wave: "sine", freq: 120, to: 55, slide: 0.06, dur: 0.07, env: [0.001, 0.05, 0, 0.02], vol: 0.32 })
  )
)

// 6. collapse_thud: deep heavy mass detachment boom/rumble
sfx("collapse_thud", { vol: 0.85, fx: [drive({ amount: 1.45 }), reverb({ size: 0.65, damp: 0.6, mix: 0.22 }), limiter({ ceiling: 0.80 })] },
  // Massive sub-bass detachment slam
  tone({ wave: "sine", freq: 98, to: 28, slide: 0.36, dur: 0.48, env: [0.003, 0.28, 0.12, 0.18], vol: 0.78 }),
  // Deep concrete mass rumble
  noise({ color: "brown", dur: 0.78, env: [0.006, 0.34, 0.22, 0.24], vol: 0.72, filter: { type: "lp", from: 520, to: 95, q: 0.9 } }),
  // Initial fracture snap
  noise({ color: "white", dur: 0.09, env: [0.001, 0.045, 0, 0.04], vol: 0.38, filter: { type: "bp", from: 1600, to: 420, q: 1.0 } }),
  // Secondary heavy settle thud
  at(0.16, tone({ wave: "sine", freq: 72, to: 32, slide: 0.22, dur: 0.28, env: [0.004, 0.16, 0, 0.10], vol: 0.45 })),
  at(0.22, noise({ color: "pink", dur: 0.38, env: [0.01, 0.16, 0.1, 0.14], vol: 0.22, filter: { type: "lp", from: 900, to: 180 } }))
)

// 7. rubble_impact: mid-weight falling rock thud/clatter
sfx("rubble_impact", { vol: 0.78, fx: [limiter({ ceiling: 0.78 })] },
  tone({ wave: "sine", freq: 142, to: 56, slide: 0.09, dur: 0.12, env: [0.002, 0.08, 0, 0.04], vol: 0.56 }),
  noise({ color: "brown", dur: 0.16, env: [0.002, 0.08, 0.1, 0.06], vol: 0.54, filter: { type: "lp", from: 1400, to: 280, q: 0.9 } }),
  noise({ color: "pink", dur: 0.09, env: [0.001, 0.045, 0, 0.04], vol: 0.30, filter: { type: "bp", cutoff: 1150, q: 1.2 } }),
  // Clatter bounces
  at(0.09,
    tone({ wave: "sine", freq: 180, to: 85, slide: 0.04, dur: 0.055, env: [0.001, 0.035, 0, 0.02], vol: 0.28, pan: -0.22 }),
    noise({ color: "pink", dur: 0.06, env: [0.001, 0.03, 0, 0.025], vol: 0.22, filter: { type: "bp", cutoff: 1500, q: 1.5 }, pan: -0.22 })
  ),
  at(0.18,
    noise({ color: "brown", dur: 0.065, env: [0.001, 0.035, 0, 0.025], vol: 0.20, filter: { type: "lp", cutoff: 820 }, pan: 0.24 })
  )
)

// 8. burst_blast: heavy wide-bore pneumatic hammer burst
sfx("burst_blast", { vol: 0.84, fx: [drive({ amount: 1.55 }), reverb({ size: 0.45, damp: 0.55, mix: 0.16 }), limiter({ ceiling: 0.80 })] },
  // Pneumatic piston slam
  tone({ wave: "sine", freq: 195, to: 40, slide: 0.16, dur: 0.24, env: [0.001, 0.13, 0.05, 0.09], vol: 0.72 }),
  // Compressed air release blast
  noise({ color: "white", dur: 0.22, env: [0.001, 0.09, 0.12, 0.08], vol: 0.46, filter: { type: "bp", from: 3200, to: 850, q: 1.0 } }),
  // Rock shatter punch
  noise({ color: "brown", dur: 0.36, env: [0.002, 0.16, 0.14, 0.12], vol: 0.68, filter: { type: "lp", from: 2600, to: 200, q: 0.8 } }),
  // Slight double-bore metallic kick
  at(0.05, tone({ wave: "square", freq: 145, to: 65, slide: 0.06, dur: 0.075, env: [0.001, 0.045, 0, 0.025], vol: 0.20, filter: { type: "lp", cutoff: 950 } }))
)

// 9. level_clear: crisp industrial-chime goal/victory stinger
sfx("level_clear", { vol: 0.78, fx: [reverb({ size: 0.62, damp: 0.42, mix: 0.26 }), limiter({ ceiling: 0.78 })] },
  // Grounded low industrial fifth
  tone({ wave: "triangle", freq: "D3", dur: 0.68, env: [0.005, 0.28, 0.22, 0.26], vol: 0.28 }),
  tone({ wave: "triangle", freq: "A3", dur: 0.68, env: [0.008, 0.28, 0.18, 0.26], vol: 0.22 }),
  // Crisp resonant metallic chime arpeggio
  tone({ wave: "fm", freq: "D5", fm: { ratio: 2.0, index: 2.0, decay: 0.18 }, dur: 0.38, env: [0.002, 0.20, 0.08, 0.16], vol: 0.30, pan: -0.18 }),
  at(0.08, tone({ wave: "fm", freq: "F#5", fm: { ratio: 2.0, index: 1.9, decay: 0.18 }, dur: 0.38, env: [0.002, 0.20, 0.08, 0.16], vol: 0.30, pan: 0.14 })),
  at(0.16, tone({ wave: "fm", freq: "A5", fm: { ratio: 2.0, index: 1.8, decay: 0.20 }, dur: 0.42, env: [0.002, 0.22, 0.08, 0.18], vol: 0.32, pan: -0.1 })),
  at(0.26, tone({ wave: "fm", freq: "D6", fm: { ratio: 2.0, index: 1.6, decay: 0.28 }, dur: 0.56, env: [0.002, 0.28, 0.10, 0.24], vol: 0.34, pan: 0.0 }))
)

// 10. ui_click: tactile brutalist mechanical click
sfx("ui_click", { vol: 0.72, fx: [limiter({ ceiling: 0.76 })] },
  tone({ wave: "square", freq: 1180, to: 380, slide: 0.014, dur: 0.022, env: [0.001, 0.014, 0, 0.006], vol: 0.26, filter: { type: "lp", cutoff: 2600 } }),
  noise({ color: "white", dur: 0.018, env: [0.001, 0.01, 0, 0.006], vol: 0.30, filter: { type: "hp", cutoff: 2400 } }),
  tone({ wave: "sine", freq: 185, to: 88, slide: 0.024, dur: 0.032, env: [0.001, 0.022, 0, 0.01], vol: 0.34 })
)

// Pack all 10 required sprites with a clean 0.05s silence gap between each
bank("sfx_bank", [
  "chip_sandstone",
  "chip_concrete",
  "chip_stone",
  "rebar_ping",
  "stress_creak",
  "collapse_thud",
  "rubble_impact",
  "burst_blast",
  "level_clear",
  "ui_click"
], { gap: 0.05 })
