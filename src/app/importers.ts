import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { parseSTL } from '../core/stl';
import type { StepOut } from '../worker/step.worker';

/** Bodies of an imported file; a body without name gets '#n'. STL files are one soup (split later). */
export interface Imported {
  parts: { name: string; soup: Float32Array }[];
}

function soupFromObject(root: THREE.Object3D): Imported {
  root.updateMatrixWorld(true);
  const parts: Imported['parts'] = [];
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry as THREE.BufferGeometry;
    const pos = g.getAttribute('position');
    const idx = g.getIndex();
    const n = idx ? idx.count : pos.count;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const k = idx ? idx.getX(i) : i;
      v.fromBufferAttribute(pos, k).applyMatrix4(mesh.matrixWorld);
      out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
    }
    parts.push({ name: mesh.name || o.parent?.name || `#${parts.length + 1}`, soup: out });
  });
  return { parts };
}

function readStep(buffer: ArrayBuffer): Promise<Imported> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../worker/step.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<StepOut>) => {
      w.terminate();
      if (e.data.ok) resolve({ parts: e.data.parts });
      else reject(new Error(e.data.message));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || 'STEP worker failed'));
    };
    w.postMessage({ buffer }, [buffer]);
  });
}

/** Y-up → Z-up (OBJ convention → BreakPoint's "down is −Z"): (x, y, z) → (x, −z, y), in place. */
export function yUpToZUp(soup: Float32Array): Float32Array {
  for (let i = 0; i < soup.length; i += 3) {
    const y = soup[i + 1];
    soup[i + 1] = -soup[i + 2];
    soup[i + 2] = y;
  }
  return soup;
}

export interface ImportOptions {
  /** OBJ only: the file uses Y as up axis. */
  yUp?: boolean;
}

export async function importFile(file: File, opt: ImportOptions = {}): Promise<Imported> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const buf = await file.arrayBuffer();
  switch (ext) {
    case 'stl':
      return { parts: [{ name: '', soup: parseSTL(buf) }] };
    case 'step':
    case 'stp':
      return readStep(buf);
    case 'obj': {
      const imp = soupFromObject(new OBJLoader().parse(new TextDecoder().decode(buf)));
      if (opt.yUp) imp.parts.forEach((p) => yUpToZUp(p.soup));
      return imp;
    }
    case '3mf':
      return soupFromObject(new ThreeMFLoader().parse(buf));
    default:
      throw new Error(`.${ext}?`);
  }
}
