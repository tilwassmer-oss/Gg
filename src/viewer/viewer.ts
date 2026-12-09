import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TriMesh, Vec3 } from '../core/mesh';

export interface Marking {
  color: string;
  triangles: number[];
}

export interface ArrowSpec {
  origin: Vec3;
  dir: Vec3;
  color: string;
}

export interface ResultView {
  /** per mesh vertex value in [0,1] (0 = no stress, 1 = allowable) */
  vertexValue: Float32Array;
  vertexDisp: Float32Array;
  dispScale: number;
  weakPoint: Vec3 | null;
}

const BASE = new THREE.Color('#c9ced6');

/** Colour map: blue -> cyan -> green -> yellow -> red for t in [0,1]. */
export function stressColor(t: number, out: THREE.Color): THREE.Color {
  const x = Math.max(0, Math.min(1, t));
  const stops = [
    [0.0, 0.17, 0.35, 0.85],
    [0.25, 0.1, 0.7, 0.85],
    [0.5, 0.2, 0.75, 0.3],
    [0.75, 0.98, 0.8, 0.1],
    [1.0, 0.86, 0.15, 0.15],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const f = (x - a[0]) / (b[0] - a[0]);
      return out.setRGB(a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]), a[3] + f * (b[3] - a[3]));
    }
  }
  return out.setRGB(0.86, 0.15, 0.15);
}

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private object: THREE.Mesh | null = null;
  private edges: THREE.LineSegments | null = null;
  private mesh: TriMesh | null = null;
  private basePositions: Float32Array | null = null;
  private overlay = new THREE.Group();
  private raycaster = new THREE.Raycaster();
  private size = 100;
  private markings: Marking[] = [];
  private result: ResultView | null = null;
  private pulse: THREE.Mesh | null = null;
  private disposed = false;
  onPick: ((tri: number) => void) | null = null;
  pickEnabled = false;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor('#f4f5f7');
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e5);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(150, -200, 150);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8a8f99', 1.6));
    const dl = new THREE.DirectionalLight('#ffffff', 1.4);
    dl.position.set(1, -1.5, 2);
    this.camera.add(dl);
    this.scene.add(this.camera);
    this.scene.add(this.overlay);

    let down: { x: number; y: number } | null = null;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved < 5) this.handleClick(e);
    });
    el.addEventListener('pointermove', (e) => {
      el.style.cursor = this.pickEnabled && this.pickAt(e) >= 0 ? 'pointer' : 'grab';
    });
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    const loop = () => {
      if (this.disposed) return;
      requestAnimationFrame(loop);
      this.controls.update();
      if (this.pulse) {
        const s = 1 + 0.35 * Math.sin(performance.now() / 250);
        this.pulse.scale.setScalar(s);
      }
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  dispose(): void {
    this.disposed = true;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private pickAt(e: PointerEvent | MouseEvent): number {
    if (!this.object) return -1;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObject(this.object, false)[0];
    return hit?.faceIndex ?? -1;
  }

  private handleClick(e: PointerEvent) {
    if (!this.pickEnabled || !this.onPick) return;
    const tri = this.pickAt(e);
    if (tri >= 0) this.onPick(tri);
  }

  setMesh(m: TriMesh | null): void {
    if (this.object) {
      this.scene.remove(this.object);
      this.object.geometry.dispose();
      this.object = null;
    }
    if (this.edges) {
      this.scene.remove(this.edges);
      this.edges.geometry.dispose();
      this.edges = null;
    }
    this.mesh = m;
    this.result = null;
    this.markings = [];
    this.clearOverlay();
    if (!m) return;
    const nTri = m.indices.length / 3;
    const pos = new Float32Array(nTri * 9);
    for (let t = 0; t < nTri; t++)
      for (let c = 0; c < 3; c++) {
        const v = m.indices[t * 3 + c];
        for (let d = 0; d < 3; d++) pos[t * 9 + c * 3 + d] = m.positions[v * 3 + d];
      }
    this.basePositions = pos;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nTri * 9), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, metalness: 0.05, roughness: 0.7, flatShading: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    this.object = new THREE.Mesh(g, mat);
    this.scene.add(this.object);
    const eg = new THREE.EdgesGeometry(g, 30);
    this.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#4a5060', transparent: true, opacity: 0.35 }));
    this.scene.add(this.edges);
    this.fit();
    this.repaint();
  }

  fit(): void {
    if (!this.object) return;
    const bs = this.object.geometry.boundingSphere!;
    this.size = bs.radius * 2;
    const d = bs.radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.1;
    const dir = new THREE.Vector3(0.6, -1, 0.7).normalize();
    this.camera.position.copy(bs.center).addScaledVector(dir, d);
    this.camera.near = d / 100;
    this.camera.far = d * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(bs.center);
    this.controls.update();
  }

  setMarkings(markings: Marking[], arrows: ArrowSpec[]): void {
    this.markings = markings;
    this.repaint();
    this.clearOverlay();
    for (const a of arrows) {
      const len = this.size * 0.25;
      const dir = new THREE.Vector3(...a.dir).normalize();
      const origin = new THREE.Vector3(...a.origin).addScaledVector(dir, -len);
      const arrow = new THREE.ArrowHelper(dir, origin, len, a.color, len * 0.3, len * 0.15);
      this.overlay.add(arrow);
    }
    this.addWeakMarker();
  }

  setResult(r: ResultView | null): void {
    this.result = r;
    this.applyDeformation();
    this.repaint();
    this.clearOverlay(true);
    this.addWeakMarker();
  }

  private clearOverlay(onlyMarker = false) {
    for (const c of [...this.overlay.children]) {
      if (onlyMarker && c.userData.kind !== 'weak') continue;
      this.overlay.remove(c);
    }
    if (!onlyMarker || this.pulse) this.pulse = null;
  }

  private addWeakMarker() {
    const wp = this.result?.weakPoint;
    if (!wp) return;
    const r = this.size * 0.02;
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(r, 24, 16),
      new THREE.MeshBasicMaterial({ color: '#e11d48', depthTest: false }),
    );
    sphere.renderOrder = 10;
    const ring = new THREE.Mesh(
      new THREE.SphereGeometry(r * 2.2, 24, 16),
      new THREE.MeshBasicMaterial({ color: '#e11d48', transparent: true, opacity: 0.25, depthTest: false }),
    );
    ring.renderOrder = 9;
    const group = new THREE.Group();
    group.add(sphere, ring);
    group.position.set(...this.displaced(wp));
    group.userData.kind = 'weak';
    this.overlay.add(group);
    this.pulse = ring;
  }

  private displaced(p: Vec3): Vec3 {
    // nearest mesh vertex displacement is a good approximation for the marker
    const r = this.result, m = this.mesh;
    if (!r || !m || r.dispScale === 0) return p;
    let best = 0, bd = Infinity;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const d = (m.positions[v * 3] - p[0]) ** 2 + (m.positions[v * 3 + 1] - p[1]) ** 2 + (m.positions[v * 3 + 2] - p[2]) ** 2;
      if (d < bd) { bd = d; best = v; }
    }
    return [0, 1, 2].map((d) => p[d] + r.dispScale * r.vertexDisp[best * 3 + d]) as Vec3;
  }

  private applyDeformation() {
    if (!this.object || !this.mesh || !this.basePositions) return;
    const attr = this.object.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    arr.set(this.basePositions);
    const r = this.result;
    if (r && r.dispScale !== 0) {
      const ix = this.mesh.indices;
      for (let i = 0; i < ix.length; i++) {
        const v = ix[i];
        for (let d = 0; d < 3; d++) arr[i * 3 + d] += r.dispScale * r.vertexDisp[v * 3 + d];
      }
    }
    attr.needsUpdate = true;
    this.object.geometry.computeVertexNormals();
    this.object.geometry.computeBoundingSphere();
    if (this.edges) {
      this.edges.visible = !(r && r.dispScale !== 0);
    }
  }

  private repaint() {
    if (!this.object || !this.mesh) return;
    const col = this.object.geometry.getAttribute('color') as THREE.BufferAttribute;
    const arr = col.array as Float32Array;
    const nTri = this.mesh.indices.length / 3;
    const c = new THREE.Color();
    if (this.result) {
      const ix = this.mesh.indices;
      for (let i = 0; i < nTri * 3; i++) {
        stressColor(this.result.vertexValue[ix[i]], c);
        arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
      }
    } else {
      for (let i = 0; i < nTri * 3; i++) {
        arr[i * 3] = BASE.r; arr[i * 3 + 1] = BASE.g; arr[i * 3 + 2] = BASE.b;
      }
      for (const mk of this.markings) {
        c.set(mk.color);
        for (const t of mk.triangles)
          for (let k = 0; k < 3; k++) {
            const o = (t * 3 + k) * 3;
            arr[o] = c.r; arr[o + 1] = c.g; arr[o + 2] = c.b;
          }
      }
    }
    col.needsUpdate = true;
  }

  screenshot(): string {
    return this.renderer.domElement.toDataURL('image/png');
  }
}
