import * as THREE from 'three';

export interface SceneSetup {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sunLight: THREE.DirectionalLight;
  dispose: () => void;
}

function createQuarryFloorTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Base weathered quarry concrete/slate tone
    ctx.fillStyle = '#5a5d61';
    ctx.fillRect(0, 0, size, size);

    // Subtle aggregate grain
    for (let i = 0; i < 6500; i++) {
      const x = (i * 73) % size;
      const y = (i * 197 + Math.floor(i / 7)) % size;
      const shade = 75 + ((i * 29) % 36);
      ctx.fillStyle = `rgb(${shade},${shade},${shade + 2})`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Concrete slab expansion joints
    ctx.strokeStyle = 'rgba(28, 30, 34, 0.42)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

    ctx.strokeStyle = 'rgba(28, 30, 34, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(22, 22);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function buildQuarryEnvironment(scene: THREE.Scene): THREE.Group {
  const env = new THREE.Group();
  env.name = 'QuarryEnvironment';

  // Main quarry yard floor at y = 0
  const floorTex = createQuarryFloorTexture();
  const floorGeo = new THREE.PlaneGeometry(140, 140);
  const floorMat = new THREE.MeshStandardMaterial({
    map: floorTex,
    roughness: 0.92,
    metalness: 0.04,
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.004;
  floor.receiveShadow = true;
  env.add(floor);

  // Brutalist stepped quarry perimeter retaining walls around ±38 m
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x6f7479,
    roughness: 0.94,
    metalness: 0.04,
  });
  const upperTerraceMat = new THREE.MeshStandardMaterial({
    color: 0x8a8275,
    roughness: 0.96,
    metalness: 0.02,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xd98a1f,
    roughness: 0.72,
    metalness: 0.08,
  });

  const wallConfigs: Array<{ x: number; z: number; w: number; d: number; h: number }> = [
    { x: 0, z: -39, w: 82, d: 4, h: 6.5 },
    { x: 0, z: 39, w: 82, d: 4, h: 6.5 },
    { x: -39, z: 0, w: 4, d: 74, h: 6.5 },
    { x: 39, z: 0, w: 4, d: 74, h: 6.5 },
  ];

  // Stepped quarry rims sit strictly behind the ±41 m outer wall perimeter with no overlapping faces
  const rimConfigs: Array<{ x: number; z: number; w: number; d: number; h: number }> = [
    { x: 0, z: -45, w: 98, d: 8, h: 11.5 },
    { x: 0, z: 45, w: 98, d: 8, h: 11.5 },
    { x: -45, z: 0, w: 8, d: 82, h: 11.5 },
    { x: 45, z: 0, w: 8, d: 82, h: 11.5 },
  ];

  for (const cfg of wallConfigs) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(cfg.w, cfg.h, cfg.d), wallMat);
    wall.position.set(cfg.x, cfg.h / 2, cfg.z);
    wall.receiveShadow = true;
    env.add(wall);
  }

  for (const cfg of rimConfigs) {
    const rim = new THREE.Mesh(new THREE.BoxGeometry(cfg.w, cfg.h, cfg.d), upperTerraceMat);
    rim.position.set(cfg.x, cfg.h / 2, cfg.z);
    env.add(rim);
  }

  // Subtle amber safety curb around the demolition pad (±16 m)
  const padRadius = 16.5;
  const curbGeoH = new THREE.BoxGeometry(padRadius * 2, 0.06, 0.18);
  const curbGeoV = new THREE.BoxGeometry(0.18, 0.06, padRadius * 2);

  const cNorth = new THREE.Mesh(curbGeoH, stripeMat);
  cNorth.position.set(0, 0.03, -padRadius);
  const cSouth = new THREE.Mesh(curbGeoH, stripeMat);
  cSouth.position.set(0, 0.03, padRadius);
  const cWest = new THREE.Mesh(curbGeoV, stripeMat);
  cWest.position.set(-padRadius, 0.03, 0);
  const cEast = new THREE.Mesh(curbGeoV, stripeMat);
  cEast.position.set(padRadius, 0.03, 0);

  env.add(cNorth, cSouth, cWest, cEast);

  scene.add(env);
  return env;
}

export interface SceneSetupOptions {
  mobile?: boolean;
}

export function createSceneSetup(
  container: HTMLElement,
  options?: SceneSetupOptions
): SceneSetup {
  const isMobile = options?.mobile ?? false;
  const scene = new THREE.Scene();
  // Crisp sunlit brutalist quarry sky + subtle haze
  const skyColor = new THREE.Color(0xc5d8e8);
  scene.background = skyColor;
  scene.fog = new THREE.FogExp2(0xcad9e6, 0.0105);

  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;

  const camera = new THREE.PerspectiveCamera(72, width / height, 0.05, 180);
  scene.add(camera);

  const renderer = new THREE.WebGLRenderer({
    antialias: !isMobile,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = isMobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const onContextLost = (e: Event): void => {
    e.preventDefault();
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  // Warm directional quarry sun with soft shadows. It sits high over the player's side of the
  // pad (+Z, where every spawn is) and off to the right, so the face the player first sees is
  // sunlit and the east faces get a slightly stronger key — shadows still fall behind / left.
  const sunLight = new THREE.DirectionalLight(0xfff1dc, 2.35);
  sunLight.position.set(17, 33, 29);
  sunLight.castShadow = true;
  const shadowSize = isMobile ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 4;
  sunLight.shadow.camera.far = 95;
  const d = 24;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.025;
  scene.add(sunLight);

  // Sky / concrete bounce hemisphere light
  const hemiLight = new THREE.HemisphereLight(0xd9ecff, 0x6b6257, 1.0);
  scene.add(hemiLight);

  // Cool opposite fill light so shadowed faces remain readable
  const fillLight = new THREE.DirectionalLight(0x9ec0e6, 0.45);
  fillLight.position.set(-18, 16, -20);
  scene.add(fillLight);

  // Low cool front-left fill: lifts the west / underside faces seen from the spawn side
  // without flattening the key light's form.
  const frontFill = new THREE.DirectionalLight(0xc7d8ec, 0.5);
  frontFill.position.set(-20, 9, 24);
  scene.add(frontFill);

  const envGroup = buildQuarryEnvironment(scene);

  const onResize = (): void => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  const dispose = (): void => {
    window.removeEventListener('resize', onResize);
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost, false);
    envGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if ('map' in m && m.map instanceof THREE.Texture) {
            m.map.dispose();
          }
          m.dispose();
        }
      }
    });
    renderer.dispose();
    if (renderer.domElement.parentElement === container) {
      container.removeChild(renderer.domElement);
    }
  };

  return {
    renderer,
    scene,
    camera,
    sunLight,
    dispose,
  };
}
