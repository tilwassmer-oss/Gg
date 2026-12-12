/** Small offscreen picture of a design surface (variant study gallery): one shared renderer, isometric view, PNG. */
import * as THREE from 'three';

let renderer: THREE.WebGLRenderer | null = null;

export function renderThumbnail(s: { positions: Float32Array; indices: Uint32Array }, size = 256, color = '#2563eb'): string {
  if (!s.indices.length) return '';
  try {
    renderer ??= new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    const scene = new THREE.Scene();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(s.positions, 3));
    g.setIndex(new THREE.BufferAttribute(s.indices, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
    scene.add(new THREE.Mesh(g, mat));
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    const bs = g.boundingSphere!;
    const dir = new THREE.Vector3(1, -1.3, 0.9).normalize();
    sun.position.copy(bs.center).addScaledVector(new THREE.Vector3(0.6, -0.4, 1), bs.radius * 4);
    scene.add(sun);
    const cam = new THREE.PerspectiveCamera(30, 1, bs.radius * 0.1, bs.radius * 20);
    cam.up.set(0, 0, 1);
    cam.position.copy(bs.center).addScaledVector(dir, bs.radius / Math.sin((15 * Math.PI) / 180) * 1.05);
    cam.lookAt(bs.center);
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, cam);
    const url = renderer.domElement.toDataURL('image/png');
    g.dispose();
    mat.dispose();
    return url;
  } catch {
    return '';
  }
}
