import {
  VOXBIN_HEADER_SIZE,
  VOXBIN_MAGIC,
  VOXBIN_VERSION,
  type VoxBinCatalog,
  type VoxBinHeader,
  type VoxBinModuleData,
} from '../core';

export function parseVoxBin(buffer: ArrayBuffer | Uint8Array): VoxBinModuleData {
  const bytes =
    buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);

  if (bytes.byteLength < VOXBIN_HEADER_SIZE) {
    throw new Error(
      `Invalid .voxbin data: expected at least ${VOXBIN_HEADER_SIZE} bytes, got ${bytes.byteLength}`
    );
  }

  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== VOXBIN_MAGIC) {
    throw new Error(
      `Invalid .voxbin magic: expected "${VOXBIN_MAGIC}", got "${magic}"`
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(4);
  if (version !== VOXBIN_VERSION) {
    throw new Error(
      `Unsupported .voxbin version: expected ${VOXBIN_VERSION}, got ${version}`
    );
  }

  const width = view.getUint16(5, true);
  const height = view.getUint16(7, true);
  const depth = view.getUint16(9, true);
  const flags = view.getUint8(11);

  const expectedPayload = width * height * depth;
  const availablePayload = bytes.byteLength - VOXBIN_HEADER_SIZE;
  if (availablePayload < expectedPayload) {
    throw new Error(
      `Truncated .voxbin payload: expected ${expectedPayload} bytes for ${width}x${height}x${depth}, got ${availablePayload}`
    );
  }

  const header: VoxBinHeader = {
    magic,
    version,
    width,
    height,
    depth,
    flags,
  };

  const voxels = bytes.slice(
    VOXBIN_HEADER_SIZE,
    VOXBIN_HEADER_SIZE + expectedPayload
  );

  return { header, voxels };
}

export async function loadVoxBinCatalog(baseUrl = './voxels'): Promise<{
  catalog: VoxBinCatalog;
  modules: Record<string, VoxBinModuleData>;
}> {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const catalogRes = await fetch(`${normalizedBase}/catalog.json`);
  if (!catalogRes.ok) {
    throw new Error(
      `Failed to load voxel catalog from ${normalizedBase}/catalog.json: ${catalogRes.status} ${catalogRes.statusText}`
    );
  }

  const catalog = (await catalogRes.json()) as VoxBinCatalog;
  const entries = Object.entries(catalog.modules);

  const loaded = await Promise.all(
    entries.map(async ([name, entry]) => {
      const url = `${normalizedBase}/${entry.file.replace(/^\/+/, '')}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(
          `Failed to load voxel module "${name}" from ${url}: ${res.status} ${res.statusText}`
        );
      }
      const buffer = await res.arrayBuffer();
      return [name, parseVoxBin(buffer)] as const;
    })
  );

  const modules: Record<string, VoxBinModuleData> = {};
  for (const [name, data] of loaded) {
    modules[name] = data;
  }

  return { catalog, modules };
}
