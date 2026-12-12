import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { AvoidShape } from '../core/gd/setup';
import type { TriMesh, Vec3 } from '../core/mesh';
import { insidePolygon } from '../app/selection';

export interface Marking {
  color: string;
  triangles: number[];
}

export interface ArrowSpec {
  origin: Vec3;
  dir: Vec3;
  color: string;
  /** optional connection line from `origin` to this point (remote loads) */
  link?: Vec3;
  /** draw a ring around the arrow (moment / torque) */
  ring?: boolean;
  /** point / circular load: disc of this radius (0 = small dot) at `origin` with normal `discNormal` */
  disc?: { radius: number; normal: Vec3 };
}

/** Symbol of a support: hatched plate (fixed), plate on rollers (sliding) or axis line (pin). */
export interface SupportGlyph {
  type: 'fixed' | 'slide' | 'pin';
  color: string;
  /** centre of the supported face (pin: point on the hole axis) */
  origin: Vec3;
  /** outward normal of the face (fixed / slide) or the hole axis (pin) */
  dir: Vec3;
  /** half size of the symbol (fixed / slide) or half length of the axis line (pin), mm */
  extent: number;
  /** plain-language tag shown next to the symbol (Essential) */
  label?: string;
}

/** design set-up shown over the model (generative design) */
export interface DesignZones {
  /** picked keep faces (triangles of the model) */
  keepTris: number[];
  /** keep-free shapes; `selected` gets the move / turn / size handles */
  shapes: AvoidShape[];
  selected: number;
  gizmo: 'translate' | 'rotate' | 'scale';
  /** imported keep-free bodies and the extra design-space body or box (outline only) */
  avoidBodies: TriMesh[];
  space: TriMesh | null;
  keepColor: string;
  avoidColor: string;
  spaceColor: string;
}

export interface ProbeMarker {
  pos: Vec3;
  label: string;
}

export interface ResultView {
  /** indexed display surface */
  positions: Float32Array;
  indices: Uint32Array;
  /** rgb per vertex */
  colors: Float32Array;
  /** displacement vector per vertex (mm) */
  disp: Float32Array;
  /** exaggeration factor for the deformed shape (0 = undeformed) */
  dispScale: number;
  weakPoint: Vec3 | null;
}

export interface SectionView {
  axis: 0 | 1 | 2;
  at: number;
  /** keep the other half */
  flip?: boolean;
  /** cut face triangles (9 floats each) and their vertex colours */
  positions: Float32Array;
  colors: Float32Array;
}

/** "Nice" grid spacing (1, 5, 10, 50 … mm) for a model of the given size. */
export function gridStep(size: number): number {
  const steps = [0.1, 0.5, 1, 5, 10, 50, 100, 500, 1000];
  for (const s of steps) if (size / s <= 25) return s;
  return 1000;
}

const BASE = new THREE.Color('#c9ced6');
const BACKING = new THREE.Color('#3f7fc0');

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

/** Free the GPU resources of an object tree (geometries, materials, textures). */
export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    for (const mat of mats) {
      (mat as THREE.MeshBasicMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

/** Methods that change what is drawn: each call schedules one new frame. */
const DRAWING_METHODS = [
  'setEnvironment', 'setPrintBed', 'showFloor', 'setMesh', 'setTheme', 'viewFrom', 'fit', 'setMarkings', 'setResult',
  'setSection', 'setProbes', 'setHighlight', 'setDesignZones',
] as const;

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private object: THREE.Mesh | null = null;
  private edges: THREE.LineSegments | null = null;
  private mesh: TriMesh | null = null;
  private overlay = new THREE.Group();
  private raycaster = new THREE.Raycaster();
  private size = 100;
  private markings: Marking[] = [];
  private result: ResultView | null = null;
  private pulse: THREE.Mesh | null = null;
  private resultObject: THREE.Mesh | null = null;
  private resultKey: { positions: Float32Array; indices: Uint32Array } | null = null;
  private floor = new THREE.Group();
  private sectionObject: THREE.Mesh | null = null;
  /** section plane gizmo: translucent plane, its outline and the drag arrow (not clipped) */
  private sectionGizmo: THREE.Group | null = null;
  private sectionHandle: THREE.Object3D | null = null;
  private sectionSide: { axis: number; s: number } | null = null;
  private sectionDrag: { at: number; x: number; y: number; px: THREE.Vector2; len: number } | null = null;
  private lastSection: SectionView | null = null;
  /** the section plane was dragged to a new position (model coordinates along its axis) */
  onSectionDrag: ((at: number) => void) | null = null;
  /** colour of the section plane gizmo (the app accent) */
  sectionColor = '#0d9488';
  private clip: THREE.Plane[] = [];
  private disposed = false;
  /** a new frame is needed (render on demand) */
  private dirty = true;
  private ro: ResizeObserver;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMove: PointerEvent | null = null;
  /** called with the floor grid spacing in mm whenever the model changes */
  onGrid: ((step: number) => void) | null = null;
  onPick: ((tri: number, point: Vec3) => void) | null = null;
  pickEnabled = false;
  /** pointer over the model while a tool is active (CSS cursor value; default crosshair) */
  toolCursor = 'crosshair';
  /** probe picking on the result surface */
  onResultPick: ((verts: [number, number, number], bary: [number, number, number], point: Vec3) => void) | null = null;
  resultPickEnabled = false;
  /** brush / lasso selection (D5.2); 'off' = normal clicking */
  private selectMode: 'off' | 'brush' | 'lasso' = 'off';
  /** brush radius, mm */
  brushRadius = 5;
  /** remove instead of add (touch has no Alt key) */
  eraser = false;
  onBrush: ((tri: number, point: Vec3, remove: boolean, phase: 'start' | 'move' | 'end') => void) | null = null;
  onLasso: ((tris: number[], remove: boolean) => void) | null = null;
  private stroke: { kind: 'brush' | 'lasso'; pointer: number; remove: boolean; poly: number[]; pending: PointerEvent | null; raf: number } | null = null;
  private overlay2d: HTMLCanvasElement;
  private idScene: THREE.Scene | null = null;
  private idTarget: THREE.WebGLRenderTarget | null = null;
  private probes = new THREE.Group();
  private env: THREE.Group = new THREE.Group();
  private bed: THREE.Group = new THREE.Group();
  private zones = new THREE.Group();
  private gizmo: TransformControls | null = null;
  /** a keep-free shape was moved, turned or resized with the handles (index, new shape) */
  onShapeChange: ((i: number, shape: AvoidShape) => void) | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor('#f4f5f7');
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e5);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(150, -200, 150);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8a8f99', 1.6));
    const dl = new THREE.DirectionalLight('#ffffff', 1.4);
    dl.position.set(1, -1.5, 2);
    this.camera.add(dl);
    this.scene.add(this.camera);
    this.scene.add(this.overlay);
    this.scene.add(this.floor);
    this.scene.add(this.probes);
    this.scene.add(this.env);
    this.scene.add(this.bed);
    this.scene.add(this.zones);

    this.overlay2d = document.createElement('canvas');
    this.overlay2d.className = 'select-overlay';
    this.overlay2d.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
    container.appendChild(this.overlay2d);

    let down: { x: number; y: number } | null = null;
    const el = this.renderer.domElement;
    // section arrow: grabbed before the orbit controls see the event
    container.addEventListener('pointerdown', (e) => this.sectionDown(e), { capture: true });
    window.addEventListener('pointermove', this.sectionMove);
    window.addEventListener('pointerup', this.sectionUp);
    // brush / lasso: registered in the capture phase so that the orbit controls are switched off before they see
    // the event; a brush stroke that does not start on the model still turns the view
    el.addEventListener('pointerdown', (e) => this.strokeStart(e), { capture: true });
    el.addEventListener('pointermove', (e) => this.strokeMove(e));
    el.addEventListener('pointerup', (e) => this.strokeEnd(e, false));
    el.addEventListener('pointercancel', (e) => this.strokeEnd(e, true));
    el.addEventListener('pointerleave', () => { if (!this.stroke) this.drawOverlay(null); });
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved < 5) this.handleClick(e);
    });
    // hover cursor: one raycast per 60 ms at most (the last pointer position counts)
    el.addEventListener('pointermove', (e) => {
      this.lastMove = e;
      if (this.selectMode !== 'off') {
        if (!this.stroke) this.hoverBrush(e);
        return;
      }
      if (this.hoverTimer || !(this.pickEnabled || this.resultPickEnabled)) {
        if (!this.pickEnabled && !this.resultPickEnabled) el.style.cursor = 'grab';
        return;
      }
      this.hoverTimer = setTimeout(() => {
        this.hoverTimer = null;
        const ev = this.lastMove;
        if (!ev || this.disposed) return;
        const hit = this.resultPickEnabled ? !!this.resultHit(ev) : this.pickEnabled && this.pickAt(ev) >= 0;
        el.style.cursor = hit ? (this.resultPickEnabled ? 'crosshair' : this.toolCursor) : 'grab';
      }, 60);
    });
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    // every call that changes the scene schedules a frame
    for (const name of DRAWING_METHODS) {
      const fn = (this[name] as (...a: unknown[]) => unknown).bind(this);
      (this as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
        const r = fn(...a);
        this.dirty = true;
        return r;
      };
    }
    // render on demand: only after changes or while the camera moves (damping)
    const loop = () => {
      if (this.disposed) return;
      requestAnimationFrame(loop);
      const moved = this.controls.update();
      if (!(moved || this.dirty)) return;
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  dispose(): void {
    this.disposed = true;
    this.gizmo?.dispose();
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.ro.disconnect();
    this.idTarget?.dispose();
    if (this.idScene) disposeTree(this.idScene);
    this.overlay2d.remove();
    this.controls.dispose();
    window.removeEventListener('pointermove', this.sectionMove);
    window.removeEventListener('pointerup', this.sectionUp);
    disposeTree(this.scene);
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.applyInset();
    this.dirty = true;
  }

  private insetRight = 0;

  /** Keep the right `px` of the canvas free for a docked panel: the image is centred in the rest. */
  setInsetRight(px: number): void {
    if (px === this.insetRight) return;
    const opening = px > this.insetRight;
    this.insetRight = px;
    this.applyInset();
    // less room: zoom out so the whole model stays visible (same viewing direction)
    if (opening && this.object) this.fit(this.camera.position.clone().sub(this.controls.target));
    this.dirty = true;
  }

  private applyInset() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    // a shifted view window moves the picture; picking and labels use the same projection
    if (this.insetRight > 0 && this.insetRight < w * 0.7) this.camera.setViewOffset(w, h, this.insetRight / 2, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  /** Switch between normal clicking and brush / lasso selection. */
  setSelectMode(mode: 'off' | 'brush' | 'lasso'): void {
    if (mode === this.selectMode) return;
    this.selectMode = mode;
    this.stroke = null;
    this.controls.enabled = true;
    // left turns, right or wheel press pans, the wheel zooms; with a selection tool the left button selects,
    // so the right one turns instead
    this.controls.mouseButtons = mode === 'off'
      ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }
      : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.renderer.domElement.style.cursor = mode === 'off' ? 'grab' : 'crosshair';
    this.drawOverlay(null);
  }

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.renderer.domElement.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private strokeStart(e: PointerEvent) {
    if (this.selectMode === 'off' || !this.object || this.stroke) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!e.isPrimary) return;
    const remove = e.altKey || this.eraser;
    if (this.selectMode === 'brush') {
      const hit = this.pickHit(e);
      if (!hit) return;
      this.onBrush?.(hit.tri, hit.point, remove, 'start');
      this.drawBrush(hit.point, e);
    }
    this.controls.enabled = false;
    this.stroke = { kind: this.selectMode, pointer: e.pointerId, remove, poly: [...this.local(e)], pending: null, raf: 0 };
    this.renderer.domElement.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  private strokeMove(e: PointerEvent) {
    const st = this.stroke;
    if (!st || e.pointerId !== st.pointer) return;
    if (st.kind === 'lasso') {
      const [x, y] = this.local(e);
      const n = st.poly.length;
      if (Math.hypot(x - st.poly[n - 2], y - st.poly[n - 1]) >= 3) st.poly.push(x, y);
      this.drawOverlay(st.poly);
      return;
    }
    // brush: at most one region per frame (the last pointer position counts)
    st.pending = e;
    if (st.raf) return;
    st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      const ev = st.pending;
      st.pending = null;
      if (!ev || this.stroke !== st) return;
      const hit = this.pickHit(ev);
      if (hit) {
        this.onBrush?.(hit.tri, hit.point, st.remove, 'move');
        this.drawBrush(hit.point, ev);
      } else this.drawOverlay(null);
    });
  }

  private strokeEnd(e: PointerEvent, cancel: boolean) {
    const st = this.stroke;
    if (!st || e.pointerId !== st.pointer) return;
    this.stroke = null;
    if (st.raf) cancelAnimationFrame(st.raf);
    this.controls.enabled = true;
    this.renderer.domElement.releasePointerCapture?.(e.pointerId);
    if (st.kind === 'brush') {
      if (!cancel && st.pending) {
        const hit = this.pickHit(st.pending);
        if (hit) this.onBrush?.(hit.tri, hit.point, st.remove, 'move');
      }
      this.onBrush?.(-1, [0, 0, 0], st.remove, 'end');
      this.hoverBrush(e);
      return;
    }
    this.drawOverlay(null);
    if (!cancel && st.poly.length >= 6) this.onLasso?.(this.lassoTriangles(st.poly), st.remove);
  }

  /** Brush outline at the surface point under the pointer. */
  private hoverBrush(e: PointerEvent) {
    if (this.selectMode !== 'brush') return this.drawOverlay(null);
    const hit = this.pickHit(e);
    if (hit) this.drawBrush(hit.point, e);
    else this.drawOverlay(null);
  }

  private drawBrush(p: Vec3, e: { clientX: number; clientY: number }) {
    // screen radius: project a point one brush radius away, perpendicular to the view
    this.camera.updateMatrixWorld();
    const c = new THREE.Vector3(...p);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const a = c.clone().project(this.camera), b = c.clone().addScaledVector(right, this.brushRadius).project(this.camera);
    const w = this.renderer.domElement.clientWidth;
    const r = Math.max(2, (Math.abs(b.x - a.x) / 2) * w);
    const [x, y] = this.local(e);
    this.drawOverlay(null, { x, y, r });
  }

  private drawOverlay(poly: number[] | null, circle?: { x: number; y: number; r: number }) {
    const cv = this.overlay2d, el = this.renderer.domElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = el.clientWidth, h = el.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const remove = this.stroke?.remove ?? this.eraser;
    const color = remove ? '#dc2626' : '#f59f00';
    if (circle) {
      g.beginPath();
      g.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
      g.fillStyle = remove ? 'rgba(220,38,38,0.12)' : 'rgba(245,159,0,0.15)';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.stroke();
      g.lineWidth = 1.5;
      g.strokeStyle = color;
      g.stroke();
    }
    if (poly && poly.length >= 4) {
      g.beginPath();
      g.moveTo(poly[0], poly[1]);
      for (let i = 2; i < poly.length; i += 2) g.lineTo(poly[i], poly[i + 1]);
      g.closePath();
      g.fillStyle = remove ? 'rgba(220,38,38,0.08)' : 'rgba(245,159,0,0.1)';
      g.fill();
      g.setLineDash([6, 4]);
      g.lineWidth = 1.5;
      g.strokeStyle = color;
      g.stroke();
      g.setLineDash([]);
    }
  }

  /**
   * Triangles visible inside the lasso polygon (canvas pixels). The model is drawn once more with the triangle
   * index as colour, so only what is actually seen (not hidden behind the front) is selected.
   */
  private lassoTriangles(poly: number[]): number[] {
    if (!this.object) return [];
    const el = this.renderer.domElement;
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]);
      y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(w - 1, Math.ceil(x1)); y1 = Math.min(h - 1, Math.ceil(y1));
    if (x1 < x0 || y1 < y0) return [];
    if (!this.idScene) {
      const src = this.object.geometry;
      const n = src.getAttribute('position').count;
      const id = new Uint8Array(n * 3);
      for (let v = 0; v < n; v++) {
        const t = Math.floor(v / 3) + 1;
        id[v * 3] = t & 255; id[v * 3 + 1] = (t >> 8) & 255; id[v * 3 + 2] = (t >> 16) & 255;
      }
      const g = new THREE.BufferGeometry();
      // own attribute object on the same array: disposing the pick scene must not free the model's GL buffer
      g.setAttribute('position', new THREE.BufferAttribute((src.getAttribute('position') as THREE.BufferAttribute).array, 3));
      g.setAttribute('tid', new THREE.BufferAttribute(id, 3, true));
      const mat = new THREE.ShaderMaterial({
        vertexShader: 'attribute vec3 tid; varying vec3 vId; void main() { vId = tid; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'varying vec3 vId; void main() { gl_FragColor = vec4(vId, 1.0); }',
      });
      this.idScene = new THREE.Scene();
      this.idScene.add(new THREE.Mesh(g, mat));
    }
    if (!this.idTarget || this.idTarget.width !== w || this.idTarget.height !== h) {
      this.idTarget?.dispose();
      this.idTarget = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true });
    }
    const prevColor = new THREE.Color();
    this.renderer.getClearColor(prevColor);
    const prevAlpha = this.renderer.getClearAlpha();
    this.renderer.setRenderTarget(this.idTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(this.idScene, this.camera);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const buf = new Uint8Array(bw * bh * 4);
    // render targets start at the bottom left
    this.renderer.readRenderTargetPixels(this.idTarget, x0, h - 1 - y1, bw, bh, buf);
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(prevColor, prevAlpha);
    this.dirty = true;
    const found = new Set<number>();
    for (let j = 0; j < bh; j++) {
      const y = y1 - j + 0.5;
      for (let i = 0; i < bw; i++) {
        const k = (j * bw + i) * 4;
        const t = buf[k] | (buf[k + 1] << 8) | (buf[k + 2] << 16);
        if (t === 0 || found.has(t - 1)) continue;
        if (insidePolygon(x0 + i + 0.5, y, poly)) found.add(t - 1);
      }
    }
    return [...found];
  }

  private pickHit(e: PointerEvent | MouseEvent): { tri: number; point: Vec3 } | null {
    if (!this.object) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObject(this.object, false)[0];
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null;
    return { tri: hit.faceIndex, point: [hit.point.x, hit.point.y, hit.point.z] };
  }

  private pickAt(e: PointerEvent | MouseEvent): number {
    return this.pickHit(e)?.tri ?? -1;
  }

  private resultHit(e: PointerEvent | MouseEvent) {
    if (!this.resultObject) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObject(this.resultObject, false);
    // ignore parts removed by the section plane
    return hits.find((h) => this.clip.every((pl) => pl.distanceToPoint(h.point) >= 0)) ?? null;
  }

  private handleClick(e: PointerEvent) {
    if (this.selectMode !== 'off' && !this.resultPickEnabled) return;
    if (this.resultPickEnabled && this.onResultPick) {
      const hit = this.resultHit(e);
      if (!hit || !hit.face) return;
      const pos = this.resultObject!.geometry.getAttribute('position') as THREE.BufferAttribute;
      const { a, b, c } = hit.face;
      const A = new THREE.Vector3().fromBufferAttribute(pos, a), B = new THREE.Vector3().fromBufferAttribute(pos, b), C = new THREE.Vector3().fromBufferAttribute(pos, c);
      const bc = new THREE.Vector3();
      THREE.Triangle.getBarycoord(hit.point, A, B, C, bc);
      // undeformed position of the picked point
      const rp = this.result!.positions;
      const p: Vec3 = [0, 1, 2].map((d) => bc.x * rp[a * 3 + d] + bc.y * rp[b * 3 + d] + bc.z * rp[c * 3 + d]) as Vec3;
      this.onResultPick([a, b, c], [bc.x, bc.y, bc.z], p);
      return;
    }
    if (!this.pickEnabled || !this.onPick) return;
    const hit = this.pickHit(e);
    if (hit) this.onPick(hit.tri, hit.point);
  }

  private design: THREE.Group = new THREE.Group();

  /**
   * Optimised shape of a topology optimisation (generative design): drawn solid, the original part translucent
   * (with its support and load colours); null shows the part again.
   */
  setDesign(d: { positions: Float32Array; indices: Uint32Array } | null, showPart = true): void {
    if (!this.design.parent) this.scene.add(this.design);
    for (const c of [...this.design.children]) {
      this.design.remove(c);
      disposeTree(c);
    }
    if (this.object) {
      const m = this.object.material as THREE.MeshStandardMaterial;
      m.transparent = !!d;
      m.opacity = d ? 0.16 : 1;
      m.depthWrite = !d;
      m.visible = !d || showPart;
      m.needsUpdate = true;
    }
    if (this.edges) this.edges.visible = !d || showPart;
    if (d) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(d.positions, 3));
      g.setIndex(new THREE.BufferAttribute(d.indices, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
        color: this.dark ? '#78a6f5' : '#2563eb', metalness: 0.05, roughness: 0.6, side: THREE.DoubleSide,
      }));
      this.design.add(mesh);
    }
    this.dirty = true;
  }

  /** Design set-up of the generative design: keep faces green, keep-free shapes and bodies red, design space outlined. */
  setDesignZones(z: DesignZones | null): void {
    if (this.gizmo) {
      this.gizmo.detach();
      this.scene.remove(this.gizmo.getHelper());
    }
    for (const c of [...this.zones.children]) {
      (c.userData.cleanup as (() => void) | undefined)?.();
      this.zones.remove(c);
      disposeTree(c);
    }
    if (!z) return;
    const m = this.mesh;
    if (m && z.keepTris.length) {
      const pos = new Float32Array(z.keepTris.length * 9);
      z.keepTris.forEach((t, i) => {
        for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) pos[i * 9 + c * 3 + d] = m.positions[m.indices[t * 3 + c] * 3 + d];
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const keep = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: z.keepColor, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      keep.renderOrder = 4;
      this.zones.add(keep);
    }
    const translucent = (color: string, opacity: number) => new THREE.MeshStandardMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, roughness: 0.8 });
    const bodyMesh = (t: TriMesh, color: string, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(t.positions), 3));
      g.setIndex(new THREE.BufferAttribute(t.indices, 1));
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, translucent(color, opacity));
      mesh.renderOrder = 5;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
      this.zones.add(mesh, edges);
    };
    for (const b of z.avoidBodies) bodyMesh(b, z.avoidColor, 0.3);
    if (z.space) bodyMesh(z.space, z.spaceColor, 0.08);
    z.shapes.forEach((sh, i) => {
      const geo = sh.kind === 'box' ? new THREE.BoxGeometry(1, 1, 1) : new THREE.CylinderGeometry(1, 1, 1, 40);
      const obj = new THREE.Mesh(geo, translucent(z.avoidColor, i === z.selected ? 0.45 : 0.3));
      obj.renderOrder = 5;
      obj.position.set(...sh.center);
      obj.rotation.set(...(sh.rot ?? [0, 0, 0]));
      if (sh.kind === 'box') obj.scale.set(...sh.size);
      else obj.scale.set(sh.radius, sh.height, sh.radius);
      obj.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: z.avoidColor })));
      this.zones.add(obj);
      if (i !== z.selected) return;
      if (!this.gizmo) {
        this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
        this.gizmo.addEventListener('dragging-changed', (e) => { this.controls.enabled = !(e as unknown as { value: boolean }).value; });
        this.gizmo.addEventListener('change', () => (this.dirty = true));
      }
      const gz = this.gizmo;
      gz.setMode(z.gizmo);
      gz.setSpace('local');
      gz.size = 0.8;
      gz.attach(obj);
      this.scene.add(gz.getHelper());
      // report the new shape when a drag ends (the App stores it; rebuilding during the drag would lose the handle)
      const onUp = () => {
        const c: Vec3 = [obj.position.x, obj.position.y, obj.position.z];
        const rot: Vec3 = [obj.rotation.x, obj.rotation.y, obj.rotation.z];
        const sc = obj.scale;
        const next: AvoidShape = sh.kind === 'box'
          ? { kind: 'box', center: c, rot, size: [Math.abs(sc.x), Math.abs(sc.y), Math.abs(sc.z)] }
          : { kind: 'cyl', center: c, rot, radius: Math.max(Math.abs(sc.x), Math.abs(sc.z)), height: Math.abs(sc.y) };
        this.onShapeChange?.(i, next);
      };
      gz.addEventListener('mouseUp', onUp);
      obj.userData.cleanup = () => gz.removeEventListener('mouseUp', onUp);
    });
  }

  /** Surrounding bodies (not analysed): drawn translucent. */
  setEnvironment(m: TriMesh | null): void {
    for (const c of [...this.env.children]) {
      this.env.remove(c);
      disposeTree(c);
    }
    if (!m) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.positions), 3));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      color: '#8b95a7', transparent: true, opacity: 0.28, depthWrite: false, roughness: 0.8, side: THREE.DoubleSide,
    }));
    mesh.renderOrder = 2;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30),
      new THREE.LineBasicMaterial({ color: '#6b7486', transparent: true, opacity: 0.35, depthWrite: false }));
    this.env.add(mesh, edges);
  }

  /**
   * Print bed under the model for build direction `dir` (unit, pointing from the bed upwards);
   * null hides it.
   */
  setPrintBed(dir: Vec3 | null, color = '#0d9488'): void {
    for (const c of [...this.bed.children]) {
      this.bed.remove(c);
      disposeTree(c);
    }
    if (!dir || !this.mesh) return;
    const n = new THREE.Vector3(...dir).normalize();
    const p = this.mesh.positions;
    let lo = Infinity;
    const c = new THREE.Vector3();
    for (let i = 0; i < p.length; i += 3) {
      const d = p[i] * n.x + p[i + 1] * n.y + p[i + 2] * n.z;
      if (d < lo) lo = d;
      c.x += p[i]; c.y += p[i + 1]; c.z += p[i + 2];
    }
    c.divideScalar(p.length / 3);
    const centre = c.clone().addScaledVector(n, lo - c.dot(n) - this.size * 0.004);
    const S = this.size * 1.1;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(S, S),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
    const lines: number[] = [];
    const k = 10;
    for (let i = 0; i <= k; i++) {
      const t = -S / 2 + (S * i) / k;
      lines.push(t, -S / 2, 0, t, S / 2, 0, -S / 2, t, 0, S / 2, t, 0);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const grid = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false }));
    const arrow = new THREE.ArrowHelper(n, new THREE.Vector3(S * 0.42, -S * 0.42, 0).applyQuaternion(q).add(centre),
      this.size * 0.3, color, this.size * 0.07, this.size * 0.04);
    for (const o of [plate, grid]) {
      o.quaternion.copy(q);
      o.position.copy(centre);
      this.bed.add(o);
    }
    this.bed.add(arrow);
    // the floor grid and the axis cross stay: orientation and scale are still needed when a print bed is shown
  }

  showFloor(on: boolean): void {
    this.floor.visible = on;
  }

  setMesh(m: TriMesh | null): void {
    if (this.object) {
      this.scene.remove(this.object);
      disposeTree(this.object);
      this.object = null;
    }
    if (this.edges) {
      this.scene.remove(this.edges);
      disposeTree(this.edges);
      this.edges = null;
    }
    this.mesh = m;
    if (this.idScene) disposeTree(this.idScene);
    this.idScene = null;
    this.setResult(null);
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
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nTri * 9), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, metalness: 0.05, roughness: 0.7, flatShading: true,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
    });
    this.object = new THREE.Mesh(g, mat);
    this.scene.add(this.object);
    const eg = new THREE.EdgesGeometry(g, 30);
    this.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#4a5060', transparent: true, opacity: 0.35 }));
    this.scene.add(this.edges);
    this.buildFloor(m);
    this.fit();
    this.repaint();
  }

  private dark = false;
  private floorMesh: TriMesh | null = null;

  /** Light or dark background and floor grid. */
  setTheme(dark: boolean): void {
    this.dark = dark;
    this.renderer.setClearColor(dark ? '#19191c' : '#f4f5f7');
    if (this.floorMesh) this.buildFloor(this.floorMesh);
    this.repaint();
  }

  /** Floor grid in the XY plane at the lowest point of the model, plus a small XYZ axis cross. */
  private buildFloor(m: TriMesh) {
    this.floorMesh = m;
    for (const c of [...this.floor.children]) {
      this.floor.remove(c);
      disposeTree(c);
    }
    const p = m.positions;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3)
      for (let d = 0; d < 3; d++) {
        min[d] = Math.min(min[d], p[i + d]);
        max[d] = Math.max(max[d], p[i + d]);
      }
    const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
    const step = gridStep(size);
    const major = step * 5 <= size ? step * 5 : step * 10;
    const pad = size * 0.6;
    const x0 = Math.floor((min[0] - pad) / major) * major, x1 = Math.ceil((max[0] + pad) / major) * major;
    const y0 = Math.floor((min[1] - pad) / major) * major, y1 = Math.ceil((max[1] + pad) / major) * major;
    const z = min[2] - size * 0.002;
    const minor: number[] = [], majorL: number[] = [];
    const eps = step * 1e-6;
    for (let x = x0; x <= x1 + eps; x += step) {
      const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-6;
      (isMajor ? majorL : minor).push(x, y0, z, x, y1, z);
    }
    for (let y = y0; y <= y1 + eps; y += step) {
      const isMajor = Math.abs(y / major - Math.round(y / major)) < 1e-6;
      (isMajor ? majorL : minor).push(x0, y, z, x1, y, z);
    }
    const lines = (arr: number[], color: string, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    };
    this.floor.add(lines(minor, this.dark ? '#3d3d44' : '#9aa3b2', 0.35), lines(majorL, this.dark ? '#55555e' : '#6b7486', 0.6));
    // small axis cross next to the lower front corner of the model
    const L = step * 2;
    const o = new THREE.Vector3(min[0] - step * 3, min[1] - step * 3, z);
    const ax = (dir: [number, number, number], color: string) =>
      new THREE.ArrowHelper(new THREE.Vector3(...dir), o, L, color, L * 0.25, L * 0.12);
    this.floor.add(ax([1, 0, 0], '#e03131'), ax([0, 1, 0], '#2f9e44'), ax([0, 0, 1], '#2f6fdb'));
    this.onGrid?.(step);
  }


  /** Screen (client) coordinates of a world point. */
  project(p: Vec3): { x: number; y: number } {
    this.camera.updateMatrixWorld();
    const v = new THREE.Vector3(...p).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  /** Look at the model from direction `dir` (from target towards camera). */
  viewFrom(dir: Vec3): void {
    this.fit(new THREE.Vector3(...dir));
  }

  fit(viewDir?: THREE.Vector3): void {
    if (!this.object) return;
    const bs = this.object.geometry.boundingSphere!;
    this.size = bs.radius * 2;
    // the model has to fit the free part of the canvas in both directions
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    const free = Math.max(0.2, (w - (this.insetRight < w * 0.7 ? this.insetRight : 0)) / h);
    const half = (this.camera.fov * Math.PI) / 360;
    const d = bs.radius / Math.sin(Math.min(half, Math.atan(Math.tan(half) * free))) * 1.1;
    const dir = (viewDir ?? new THREE.Vector3(0.6, -1, 0.7)).clone().normalize();
    this.camera.position.copy(bs.center).addScaledVector(dir, d);
    this.camera.near = d / 100;
    this.camera.far = d * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(bs.center);
    this.controls.update();
  }

  setMarkings(markings: Marking[], arrows: ArrowSpec[], glyphs: SupportGlyph[] = []): void {
    this.markings = markings;
    this.repaint();
    this.clearOverlay();
    for (const gl of glyphs) this.overlay.add(this.supportGlyph(gl));
    for (const a of arrows) {
      const len = this.size * 0.25;
      const dir = new THREE.Vector3(...a.dir).normalize();
      if (a.disc) {
        const nrm = new THREE.Vector3(...a.disc.normal).normalize();
        const rad = Math.max(a.disc.radius, this.size * 0.012);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(rad, 40),
          new THREE.MeshBasicMaterial({ color: a.color, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
        disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm);
        disc.position.set(...a.origin).addScaledVector(nrm, this.size * 0.002);
        disc.renderOrder = 3;
        this.overlay.add(disc);
      }
      const origin = new THREE.Vector3(...a.origin).addScaledVector(dir, a.ring ? 0 : -len);
      const arrow = new THREE.ArrowHelper(dir, origin, len, a.color, len * 0.3, len * 0.15);
      this.overlay.add(arrow);
      if (a.link) {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a.origin), new THREE.Vector3(...a.link)]);
        const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: a.color, dashSize: len * 0.08, gapSize: len * 0.05 }));
        line.computeLineDistances();
        this.overlay.add(line);
        const dot = new THREE.Mesh(new THREE.SphereGeometry(len * 0.04, 16, 12), new THREE.MeshBasicMaterial({ color: a.color }));
        dot.position.set(...a.origin);
        this.overlay.add(dot);
      }
      if (a.ring) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(len * 0.3, len * 0.02, 8, 48, Math.PI * 1.6),
          new THREE.MeshBasicMaterial({ color: a.color }),
        );
        ring.position.copy(new THREE.Vector3(...a.origin).addScaledVector(dir, len * 0.5));
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        this.overlay.add(ring);
      }
    }
    this.addWeakMarker();
  }

  setResult(r: ResultView | null): void {
    this.result = r;
    const same = r && this.resultObject && this.resultKey &&
      this.resultKey.positions === r.positions && this.resultKey.indices === r.indices;
    if (!same && this.resultObject) {
      this.scene.remove(this.resultObject);
      disposeTree(this.resultObject);
      this.resultObject = null;
      this.resultKey = null;
    }
    if (r && this.object) {
      const n = r.positions.length / 3;
      if (!this.resultObject) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
        g.setIndex(new THREE.BufferAttribute(r.indices, 1));
        this.resultObject = new THREE.Mesh(
          g,
          new THREE.MeshStandardMaterial({
            vertexColors: true, metalness: 0.05, roughness: 0.75, flatShading: true,
            polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
            clippingPlanes: this.clip, side: THREE.DoubleSide,
          }),
        );
        this.resultKey = { positions: r.positions, indices: r.indices };
        this.scene.add(this.resultObject);
      }
      const g = this.resultObject.geometry;
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const pa = pos.array as Float32Array;
      for (let i = 0; i < pa.length; i++) pa[i] = r.positions[i] + r.dispScale * r.disp[i];
      pos.needsUpdate = true;
      const col = g.getAttribute('color') as THREE.BufferAttribute;
      (col.array as Float32Array).set(r.colors);
      col.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingSphere();
    }
    // The original mesh stays as a neutral backing surface (hides seams of the subdivided result
    // mesh); it is hidden when the deformed shape is shown.
    if (this.object) {
      (this.object.material as THREE.Material).visible = !(r && r.dispScale !== 0);
      this.repaint();
    }
    if (this.edges) this.edges.visible = !(r && r.dispScale !== 0);
    if (!r) this.setSection(null);
    this.clearOverlay(true);
    this.addWeakMarker();
  }

  /** Cut the result open: everything beyond the plane is hidden, the cut face is coloured. Like a section analysis
   * in CAD, the plane is drawn with its outline and an arrow that drags it along its axis. */
  setSection(sec: SectionView | null): void {
    if (this.sectionObject) {
      this.scene.remove(this.sectionObject);
      disposeTree(this.sectionObject);
      this.sectionObject = null;
    }
    if (this.sectionGizmo) {
      this.scene.remove(this.sectionGizmo);
      disposeTree(this.sectionGizmo);
      this.sectionGizmo = null;
      this.sectionHandle = null;
    }
    this.clip.length = 0;
    this.lastSection = sec;
    if (sec) {
      // the kept half is chosen once per axis (the one farther from the camera, so the cut face looks towards the
      // viewer) and then stays put while the plane moves; "flip" keeps the other one
      if (!this.sectionSide || this.sectionSide.axis !== sec.axis)
        this.sectionSide = { axis: sec.axis, s: this.camera.position.getComponent(sec.axis) > sec.at ? -1 : 1 };
      const s = this.sectionSide.s * (sec.flip ? -1 : 1);
      const n = new THREE.Vector3();
      n.setComponent(sec.axis, s);
      // (tiny offset so the cut face itself is not clipped)
      this.clip.push(new THREE.Plane(n, -s * sec.at + 1e-4 * this.size));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(sec.positions, 3));
      g.setAttribute('color', new THREE.BufferAttribute(sec.colors, 3));
      this.sectionObject = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      this.scene.add(this.sectionObject);
      this.buildSectionGizmo(sec.axis, sec.at, -s);
    }
    for (const o of [this.object, this.edges, this.resultObject]) {
      if (!o) continue;
      const m = o.material as THREE.Material;
      m.clippingPlanes = this.clip.length ? this.clip : null;
      m.needsUpdate = true;
    }
    this.dirty = true;
  }

  /** translucent plane a little larger than the model's cross-section, its outline and the drag arrow pointing
   * to the removed half (dir: +1 or -1 along the axis) */
  private buildSectionGizmo(axis: number, at: number, dir: number) {
    const geo = this.object?.geometry;
    if (!geo) return;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const [a1, a2] = [0, 1, 2].filter((d) => d !== axis);
    const pad = this.size * 0.08;
    const lo = [bb.min.x, bb.min.y, bb.min.z], hi = [bb.max.x, bb.max.y, bb.max.z];
    const P = (u: number, v: number) => { const p = new THREE.Vector3(); p.setComponent(axis, at); p.setComponent(a1, u); p.setComponent(a2, v); return p; };
    const u0 = lo[a1] - pad, u1 = hi[a1] + pad, v0 = lo[a2] - pad, v1 = hi[a2] + pad;
    const corners = [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)];
    const color = new THREE.Color(this.sectionColor);
    const group = new THREE.Group();
    const plane = new THREE.BufferGeometry().setFromPoints([corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]]);
    const fill = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }));
    fill.renderOrder = 5;
    const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }));
    outline.renderOrder = 6;
    // arrow in the middle of the plane: shaft and cone, drawn on top
    const len = this.size * 0.22, r = this.size * 0.018;
    const handle = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.35, r * 0.35, len * 0.7, 12), mat);
    shaft.position.y = len * 0.35;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, len * 0.3, 20), mat);
    cone.position.y = len * 0.85;
    // wider invisible grip, so the thin arrow is easy to grab
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.6, r * 1.6, len, 8), new THREE.MeshBasicMaterial({ visible: false }));
    grip.position.y = len * 0.5;
    handle.add(shaft, cone, grip);
    for (const m of [shaft, cone]) m.renderOrder = 7;
    const d = new THREE.Vector3();
    d.setComponent(axis, dir);
    handle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    handle.position.copy(P((lo[a1] + hi[a1]) / 2, (lo[a2] + hi[a2]) / 2));
    handle.userData = { axis, dir, len };
    group.add(fill, outline, handle);
    this.sectionGizmo = group;
    this.sectionHandle = handle;
    this.scene.add(group);
  }

  private sectionDown(e: PointerEvent) {
    if (!this.sectionHandle || !this.onSectionDrag || !this.lastSection || e.button !== 0) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    if (!ray.intersectObject(this.sectionHandle, true).length) return;
    e.stopPropagation();
    e.preventDefault();
    // the axis as a screen vector: pixels per model unit along the axis
    const { axis } = this.sectionHandle.userData as { axis: number };
    const o = this.sectionHandle.position.clone();
    const L = this.size * 0.25;
    const q = o.clone();
    q.setComponent(axis, q.getComponent(axis) + L);
    const sp = (v: THREE.Vector3) => { const w = v.clone().project(this.camera); return new THREE.Vector2((w.x + 1) * rect.width / 2, (1 - w.y) * rect.height / 2); };
    const px = sp(q).sub(sp(o));
    this.sectionDrag = { at: this.lastSection.at, x: e.clientX, y: e.clientY, px, len: L };
    this.controls.enabled = false;
    this.renderer.domElement.style.cursor = 'grabbing';
  }

  private sectionMove = (e: PointerEvent) => {
    const dr = this.sectionDrag;
    if (!dr || !this.onSectionDrag) return;
    const l2 = dr.px.lengthSq();
    if (l2 < 1e-6) return;
    const t = ((e.clientX - dr.x) * dr.px.x + (e.clientY - dr.y) * dr.px.y) / l2;
    this.onSectionDrag(dr.at + t * dr.len);
  };

  private sectionUp = () => {
    if (!this.sectionDrag) return;
    this.sectionDrag = null;
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = 'grab';
  };

  private supportGlyph(gl: SupportGlyph): THREE.Object3D {
    const n = new THREE.Vector3(...gl.dir).normalize();
    const o = new THREE.Vector3(...gl.origin);
    // local frame: u, v in the face, n outwards
    const u = new THREE.Vector3(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).cross(n).normalize();
    const v = n.clone().cross(u);
    const P = (a: number, b: number, c: number) => o.clone().addScaledVector(u, a).addScaledVector(v, b).addScaledVector(n, c);
    const pts: THREE.Vector3[] = [];
    const seg = (p: THREE.Vector3, q: THREE.Vector3) => pts.push(p, q);
    const a = gl.extent;
    if (gl.type === 'pin') {
      // dashed axis line through the hole, a little longer than the hole
      const L = a * 1.25, k = 14;
      for (let i = 0; i < k; i += 2) seg(o.clone().addScaledVector(n, -L + (2 * L * i) / k), o.clone().addScaledVector(n, -L + (2 * L * (i + 1)) / k));
      // rotation arrow around the axis at one end: "can turn around the bolt"
      const R = Math.max(a * 0.5, this.size * 0.035), c = o.clone().addScaledVector(n, L * 1.05), m = 28;
      const ring = (ph: number) => c.clone().addScaledVector(u, R * Math.cos(ph)).addScaledVector(v, R * Math.sin(ph));
      const end = 1.6 * Math.PI;
      for (let i = 0; i < m; i++) seg(ring((end * i) / m), ring((end * (i + 1)) / m));
      const tip = ring(end), back = ring(end - 0.35);
      const tan = tip.clone().sub(back).normalize(), rad = tip.clone().sub(c).normalize();
      seg(tip, tip.clone().addScaledVector(tan, -R * 0.35).addScaledVector(rad, R * 0.25));
      seg(tip, tip.clone().addScaledVector(tan, -R * 0.35).addScaledVector(rad, -R * 0.25));
    } else {
      const d = a * 0.08; // small gap off the surface
      const sq = [P(-a, -a, d), P(a, -a, d), P(a, a, d), P(-a, a, d)];
      for (let i = 0; i < 4; i++) seg(sq[i], sq[(i + 1) % 4]);
      if (gl.type === 'fixed') {
        // ground hatching behind the plate
        for (let i = 0; i <= 6; i++) {
          const t = -a + (2 * a * i) / 6;
          seg(P(t, -a, d), P(t - a * 0.35, -a, d + a * 0.35));
          seg(P(t, a, d), P(t - a * 0.35, a, d + a * 0.35));
        }
        // screw heads on the plate: "screwed or glued on"
        for (const [cu, cv] of [[-0.55, -0.55], [0.55, -0.55], [0.55, 0.55], [-0.55, 0.55]]) {
          const rr = a * 0.16, m = 14;
          for (let i = 0; i < m; i++) {
            const p0 = (2 * Math.PI * i) / m, p1 = (2 * Math.PI * (i + 1)) / m;
            seg(P(a * cu + rr * Math.cos(p0), a * cv + rr * Math.sin(p0), d), P(a * cu + rr * Math.cos(p1), a * cv + rr * Math.sin(p1), d));
          }
          seg(P(a * cu - rr * 0.7, a * cv, d), P(a * cu + rr * 0.7, a * cv, d));
          seg(P(a * cu, a * cv - rr * 0.7, d), P(a * cu, a * cv + rr * 0.7, d));
        }
      } else {
        // rollers between the plate and a ground line
        const r = a * 0.22;
        for (const cu of [-a * 0.55, 0, a * 0.55]) {
          const m = 16;
          for (let i = 0; i < m; i++) {
            const p0 = (2 * Math.PI * i) / m, p1 = (2 * Math.PI * (i + 1)) / m;
            seg(P(cu + r * Math.cos(p0), 0, d + r + r * Math.sin(p0)), P(cu + r * Math.cos(p1), 0, d + r + r * Math.sin(p1)));
          }
        }
        seg(P(-a, 0, d + 2 * r), P(a, 0, d + 2 * r));
        // double arrow on the plate: "can slide along the surface"
        const h = a * 0.18;
        seg(P(-a * 0.7, a * 0.55, d), P(a * 0.7, a * 0.55, d));
        for (const sgn of [-1, 1]) {
          seg(P(sgn * a * 0.7, a * 0.55, d), P(sgn * (a * 0.7 - h), a * 0.55 + h * 0.7, d));
          seg(P(sgn * a * 0.7, a * 0.55, d), P(sgn * (a * 0.7 - h), a * 0.55 - h * 0.7, d));
        }
        for (let i = 0; i <= 5; i++) {
          const t = -a + (2 * a * i) / 5;
          seg(P(t, 0, d + 2 * r), P(t - a * 0.25, 0, d + 2 * r + a * 0.25));
        }
      }
    }
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: gl.color, depthTest: gl.type !== 'pin' }));
    lines.renderOrder = 4;
    if (!gl.label) return lines;
    const group = new THREE.Group();
    group.add(lines);
    const tag = this.tagSprite(gl.label, gl.color);
    tag.position.copy(gl.type === 'pin' ? o.clone().addScaledVector(n, a * 1.25).addScaledVector(u, this.size * 0.06) : P(0, 0, a * 0.9));
    group.add(tag);
    return group;
  }

  private clearOverlay(onlyMarker = false) {
    for (const c of [...this.overlay.children]) {
      if (onlyMarker && c.userData.kind !== 'weak') continue;
      this.overlay.remove(c);
      disposeTree(c);
    }
    if (!onlyMarker || this.pulse) this.pulse = null;
  }

  private addWeakMarker() {
    const wp = this.result?.weakPoint;
    if (!wp) return;
    // map pin of constant screen size whose tip sits on the spot, so the colours there stay visible; the head
    // carries the zig-zag "break" of the BreakPoint logo. A white rim and a soft shadow make it read on every colour.
    const canvas = document.createElement('canvas');
    const S = 256, cx = S / 2, cy = 92, r = 62, tipY = 236;
    canvas.width = canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    const phi = Math.acos(r / (tipY - cy));
    const pin = () => {
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI / 2 + phi, Math.PI / 2 - phi);
      ctx.lineTo(cx, tipY);
      ctx.closePath();
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    pin(); ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 14; ctx.strokeStyle = '#ffffff'; pin(); ctx.stroke();
    pin(); ctx.fillStyle = '#d6293e'; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 36, cy + 16); ctx.lineTo(cx - 12, cy - 10); ctx.lineTo(cx + 6, cy + 8); ctx.lineTo(cx + 36, cy - 22);
    ctx.lineWidth = 11; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
    sprite.scale.setScalar(0.075);
    sprite.center.set(0.5, (S - tipY) / S);
    sprite.renderOrder = 10;
    sprite.position.set(...this.displaced(wp));
    sprite.userData.kind = 'weak';
    this.overlay.add(sprite);
  }

  private displaced(p: Vec3): Vec3 {
    // nearest mesh vertex displacement is a good approximation for the marker
    const r = this.result;
    if (!r || r.dispScale === 0) return p;
    const q = r.positions;
    let best = 0, bd = Infinity;
    for (let v = 0; v < q.length / 3; v++) {
      const d = (q[v * 3] - p[0]) ** 2 + (q[v * 3 + 1] - p[1]) ** 2 + (q[v * 3 + 2] - p[2]) ** 2;
      if (d < bd) { bd = d; best = v; }
    }
    return [0, 1, 2].map((d) => p[d] + r.dispScale * r.disp[best * 3 + d]) as Vec3;
  }

  private repaint() {
    if (!this.object || !this.mesh) return;
    const col = this.object.geometry.getAttribute('color') as THREE.BufferAttribute;
    const arr = col.array as Float32Array;
    const nTri = this.mesh.indices.length / 3;
    const c = new THREE.Color();
    {
      const base = this.result ? BACKING : BASE;
      for (let i = 0; i < nTri * 3; i++) {
        arr[i * 3] = base.r; arr[i * 3 + 1] = base.g; arr[i * 3 + 2] = base.b;
      }
      for (const mk of this.result ? [] : this.markings) {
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

  private highlight: THREE.Mesh | null = null;

  /** Emphasise triangles of the model (e.g. surface the voxel model does not represent); null removes it. */
  setHighlight(tris: ArrayLike<number> | null, color = '#d6336c'): void {
    if (this.highlight) {
      this.scene.remove(this.highlight);
      disposeTree(this.highlight);
      this.highlight = null;
    }
    const m = this.mesh;
    if (!tris || !tris.length || !m) return;
    const pos = new Float32Array(tris.length * 9);
    for (let i = 0; i < tris.length; i++)
      for (let c = 0; c < 3; c++) {
        const v = m.indices[tris[i] * 3 + c];
        for (let d = 0; d < 3; d++) pos[i * 9 + c * 3 + d] = m.positions[v * 3 + d];
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.highlight = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.85,
    }));
    this.highlight.renderOrder = 9;
    this.scene.add(this.highlight);
  }

  /** Numbered probe markers on the result. */
  setProbes(list: ProbeMarker[]): void {
    for (const c of [...this.probes.children]) {
      this.probes.remove(c);
      disposeTree(c);
    }
    const r = this.size * 0.012;
    for (const p of list) {
      const g = new THREE.Group();
      const dot = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), new THREE.MeshBasicMaterial({ color: '#111827', depthTest: false }));
      dot.renderOrder = 11;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.arc(32, 32, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 34px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.label, 32, 34);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
      sprite.scale.setScalar(r * 5);
      sprite.position.set(r * 3, r * 3, r * 3);
      sprite.renderOrder = 12;
      g.add(dot, sprite);
      g.position.set(...p.pos);
      this.probes.add(g);
    }
  }

  /** small rounded tag with text in a given colour, constant size on screen, drawn on top */
  private tagSprite(text: string, color: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = '600 30px system-ui, -apple-system, sans-serif';
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 32, h = 48;
    canvas.width = w; canvas.height = h;
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
    const H = 0.034;
    sprite.scale.set((H * w) / h, H, 1);
    sprite.center.set(0.5, 0);
    sprite.renderOrder = 9;
    return sprite;
  }

  /** big double arrow along one axis through a point, in the colour of that axis (help for the axis toggles) */
  setAxisHint(hint: { origin: Vec3; axis: 0 | 1 | 2 } | null): void {
    if (this.axisHint) {
      this.scene.remove(this.axisHint);
      disposeTree(this.axisHint);
      this.axisHint = null;
    }
    if (hint) {
      const color = ['#e03131', '#2f9e44', '#1c7ed6'][hint.axis];
      const d = new THREE.Vector3();
      d.setComponent(hint.axis, 1);
      const L = this.size * 0.35, o = new THREE.Vector3(...hint.origin);
      const group = new THREE.Group();
      for (const sgn of [1, -1]) {
        const arrow = new THREE.ArrowHelper(d.clone().multiplyScalar(sgn), o, L, color, L * 0.22, L * 0.12);
        arrow.traverse((c) => {
          const m = (c as THREE.Mesh).material as THREE.Material | undefined;
          if (m) { m.depthTest = false; m.transparent = true; }
          c.renderOrder = 13;
        });
        group.add(arrow);
      }
      const tag = this.tagSprite('XYZ'[hint.axis], color);
      tag.position.copy(o).addScaledVector(d, L * 1.08);
      group.add(tag);
      this.axisHint = group;
      this.scene.add(group);
    }
    this.dirty = true;
  }
  private axisHint: THREE.Group | null = null;

  screenshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }
}
