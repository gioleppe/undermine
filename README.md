# UNDERMINE

Voxel structural-demolition FPS built with Three.js, Rapier3D, and TypeScript.

## The game

- **Campaign** — 30 authored missions across five acts (Ridgeline Quarry, The Old Waterworks,
  The Ironworks, Harbor Citadel, Meridian Power Station). Each mission pins a structure blueprint,
  a loadout and three objectives; tools are awarded by missions. `?mission=a2m3` deep-links a mission.
- **Structures** — twelve families with three variants each (arch, pavilion, bunker, bridge, tower,
  fortress, water tower, smokestack, high-rise, dam, vault, cooling tower) and three armor levels.
- **C4** — a limited per-mission loadout and the only way through Armored Steel; charges fire in
  planting order.
- **Free Play** — the seeded sandbox (`?seed=COOLER-4242`), never touches campaign progress.

Design details live in `GAME_DESIGN_DOCUMENT.md` (sections 10–13 cover structures, C4 and the campaign).

## Development

```powershell
npm run dev            # Start local Vite dev server
npm run typecheck      # Run TypeScript type check
npm run test:procgen   # Structure generator: 12 archetypes x 50 seeds + variant x armor matrix
npm run test:c4        # C4 / armor rules and session accounting
npm run test:campaign  # Every mission is beatable with its loadout; unlock rules; save migration
npm run build          # Production build into dist/
```

## Aligning the Live Website (`gioleppe.github.io`)

The live site is hosted from the sibling repository `C:\Users\tommaso.colella\projects\gioleppe.github.io` under `static\undermine\`.

`npm run build` automatically embeds a UTC DateVer (`YYYY.MM.DD.HHmm`), writes `dist\version.json`, and stamps `dist\sw.js`'s cache name so installed PWAs detect the new version on startup, clear old caches, and reload automatically.

After verifying, committing, and pushing changes in this repository:

```powershell
# 1. Build production bundle
npm run typecheck && npm run build

# 2. Pull latest gioleppe.github.io
git -C ..\gioleppe.github.io pull --ff-only

# 3. Replace static/undermine/assets and copy fresh dist/
Remove-Item -Recurse -Force ..\gioleppe.github.io\static\undermine\assets
Copy-Item -Recurse -Force dist\* ..\gioleppe.github.io\static\undermine\

# 4. Commit and push to publish
git -C ..\gioleppe.github.io add static/undermine
git -C ..\gioleppe.github.io commit -m "undermine: update UNDERMINE ($(git rev-parse --short HEAD))"
git -C ..\gioleppe.github.io push origin main
```
