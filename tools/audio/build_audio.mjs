#!/usr/bin/env node
// Build script for UNDERMINE audio assets.
// Compiles tools/audio/undermine.cx.js using uilianks/chirp + ffmpeg
// and outputs seamless OGG loops + sfx_bank.ogg/json to public/audio/.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const chirpBin = path.join(__dirname, "chirp", "bin", "chirp.js");
const sourceFile = path.join(__dirname, "undermine.cx.js");
const buildDir = path.join(__dirname, "out");
const outDir = path.join(repoRoot, "public", "audio");

const REQUIRED_SPRITES = [
  "chip_sandstone",
  "chip_concrete",
  "chip_stone",
  "rebar_ping",
  "stress_creak",
  "collapse_thud",
  "rubble_impact",
  "burst_blast",
  "level_clear",
  "ui_click",
];

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: "inherit",
    ...opts,
  });
}

function main() {
  if (!fs.existsSync(chirpBin)) {
    throw new Error(`chirp binary not found at ${chirpBin}. Clone uilianks/chirp into tools/audio/chirp.`);
  }

  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  console.log("[audio] Building undermine.cx.js via chirp...");
  run(process.execPath, [chirpBin, "build", sourceFile, "--out", buildDir, "--ogg"]);

  // Copy seamless OGG loops to public/audio/
  const loopCopies = [
    [path.join(buildDir, "sfx", "drill_idle.ogg"), path.join(outDir, "drill_idle.ogg")],
    [path.join(buildDir, "sfx", "drill_load.ogg"), path.join(outDir, "drill_load.ogg")],
    [path.join(buildDir, "sfx", "quarry_wind.ogg"), path.join(outDir, "quarry_wind.ogg")],
    [path.join(buildDir, "music", "music_groove.ogg"), path.join(outDir, "music_groove.ogg")],
  ];

  for (const [src, dst] of loopCopies) {
    if (!fs.existsSync(src)) {
      throw new Error(`Expected chirp output missing: ${src}`);
    }
    fs.copyFileSync(src, dst);
  }

  // Convert sfx_bank.wav -> public/audio/sfx_bank.ogg if chirp didn't already emit .ogg
  const bankWav = path.join(buildDir, "sfx_bank.wav");
  const bankOggBuild = path.join(buildDir, "sfx_bank.ogg");
  const bankOggOut = path.join(outDir, "sfx_bank.ogg");
  if (fs.existsSync(bankOggBuild)) {
    fs.copyFileSync(bankOggBuild, bankOggOut);
  } else if (fs.existsSync(bankWav)) {
    console.log("[audio] Encoding sfx_bank.ogg via ffmpeg...");
    run("ffmpeg", [
      "-y",
      "-loglevel", "error",
      "-i", bankWav,
      "-c:a", "libvorbis",
      "-q:a", "5",
      bankOggOut,
    ]);
  } else {
    throw new Error(`Expected bank output missing: ${bankWav}`);
  }

  // Convert chirp's Howler JSON ({ src, sprite: { name: [startMs, durMs] } })
  // into UNDERMINE's exact schema: { file: "sfx_bank.ogg", sprites: { name: { start, duration } } }
  const bankJsonBuild = path.join(buildDir, "sfx_bank.json");
  if (!fs.existsSync(bankJsonBuild)) {
    throw new Error(`Expected bank JSON missing: ${bankJsonBuild}`);
  }
  const rawBank = JSON.parse(fs.readFileSync(bankJsonBuild, "utf8"));
  const sprites = {};

  for (const key of REQUIRED_SPRITES) {
    const entry = rawBank.sprite?.[key];
    if (!entry) {
      throw new Error(`Missing required sprite "${key}" in ${bankJsonBuild}`);
    }
    const [startMs, durMs] = entry;
    sprites[key] = {
      start: Number((startMs / 1000).toFixed(4)),
      duration: Number((durMs / 1000).toFixed(4)),
    };
  }

  const outJson = {
    file: "sfx_bank.ogg",
    sprites,
  };
  fs.writeFileSync(
    path.join(outDir, "sfx_bank.json"),
    JSON.stringify(outJson, null, 2) + "\n",
    "utf8"
  );

  // Verify chirp levels for every loop and sprite
  console.log("\n[audio] Verifying chirp levels (peak & RMS)...");
  const checkNames = ["drill_idle", "drill_load", "quarry_wind", "music_groove", ...REQUIRED_SPRITES];
  for (const name of checkNames) {
    const infoOut = execFileSync(process.execPath, [chirpBin, "info", sourceFile, name], {
      encoding: "utf8",
    });
    const firstLine = infoOut.trim().split(/\r?\n/)[0];
    console.log("  " + firstLine);
    if (/clip/i.test(infoOut)) {
      throw new Error(`Clipping detected in "${name}":\n${infoOut}`);
    }
  }

  // Verify final OGG outputs via ffmpeg volumedetect (non-silent & peak <= 0 dBFS)
  console.log("\n[audio] Verifying final OGG outputs via ffmpeg...");
  const oggFiles = [
    "drill_idle.ogg",
    "drill_load.ogg",
    "quarry_wind.ogg",
    "music_groove.ogg",
    "sfx_bank.ogg",
  ];
  for (const file of oggFiles) {
    const full = path.join(outDir, file);
    const stat = fs.statSync(full);
    if (stat.size === 0) {
      throw new Error(`Empty output file: ${full}`);
    }
    const nullSink = process.platform === "win32" ? "NUL" : "/dev/null";
    const res = spawnSync(
      "ffmpeg",
      ["-hide_banner", "-i", full, "-af", "volumedetect", "-f", "null", nullSink],
      { encoding: "utf8" }
    );
    if (res.status !== 0) {
      throw new Error(`ffmpeg volumedetect failed for ${file}:\n${res.stderr}`);
    }
    const output = `${res.stdout || ""}\n${res.stderr || ""}`;
    const maxMatch = output.match(/max_volume:\s*([-\d.]+)\s*dB/);
    const meanMatch = output.match(/mean_volume:\s*([-\d.]+)\s*dB/);
    const maxDb = maxMatch ? parseFloat(maxMatch[1]) : NaN;
    const meanDb = meanMatch ? parseFloat(meanMatch[1]) : NaN;
    console.log(`  ${file} (${stat.size} bytes)  max: ${maxDb} dB  mean: ${meanDb} dB`);
    if (Number.isNaN(maxDb) || maxDb > 0.0) {
      throw new Error(`OGG peak invalid or clipping in ${file}: max_volume=${maxDb} dB`);
    }
    if (Number.isNaN(meanDb) || meanDb <= -70.0) {
      throw new Error(`OGG appears silent in ${file}: mean_volume=${meanDb} dB`);
    }
  }

  console.log("\n[audio] Done! All assets written to public/audio/");
}

main();
