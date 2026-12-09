import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { parseSTL } from '../core/stl';
import type { StepOut } from '../worker/step.worker';

export interface Imported {
  soup: Float32Array;
  bodies: number;
}

function soupFromObject(root: THREE.Object3D): Imported {
  root.updateMatrixWorld(true);
  const out: number[] = [];
  let bodies = 0;
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    bodies++;
    const g = mesh.geometry as THREE.BufferGeometry;
    const pos = g.getAttribute('position');
    const idx = g.getIndex();
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i++) {
      const k = idx ? idx.getX(i) : i;
      v.fromBufferAttribute(pos, k).applyMatrix4(mesh.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return { soup: new Float32Array(out), bodies };
}

function readStep(buffer: ArrayBuffer): Promise<Imported> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../worker/step.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<StepOut>) => {
      w.terminate();
      if (e.data.ok) resolve({ soup: e.data.soup, bodies: e.data.bodies });
      else reject(new Error(e.data.message));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || 'STEP worker failed'));
    };
    w.postMessage({ buffer }, [buffer]);
  });
}

export async function importFile(file: File): Promise<Imported> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const buf = await file.arrayBuffer();
  switch (ext) {
    case 'stl':
      return { soup: parseSTL(buf), bodies: 1 };
    case 'step':
    case 'stp':
      return readStep(buf);
    case 'obj':
      return soupFromObject(new OBJLoader().parse(new TextDecoder().decode(buf)));
    case '3mf':
      return soupFromObject(new ThreeMFLoader().parse(buf));
    default:
      throw new Error(`.${ext}?`);
  }
}
