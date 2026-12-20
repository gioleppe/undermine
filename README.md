# UNDERMINE

Voxel structural-demolition FPS built with Three.js, Rapier3D, and TypeScript.

## Development

```powershell
npm run dev           # Start local Vite dev server
npm run typecheck     # Run TypeScript type check
npm run test:procgen  # Validate procedural level generator (200 seeds)
npm run build         # Production build into dist/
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
