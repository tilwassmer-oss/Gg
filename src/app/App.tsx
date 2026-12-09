import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AnalysisInput, Mode } from '../core/analysis';
import { MODE_TARGET } from '../core/analysis';
import type { Limits } from '../core/evaluate';
import { torqueAxis, type LoadInput, type LoadKind } from '../core/loads';
import { DEFAULT_LAYER_FACTOR, DEFAULT_MATERIALS, G_N_PER_KG, type Material } from '../core/materials';
import {
  checkMesh, floodSelect, floodSelectHole, fromSoup, meshBBox, meshVolume, scaleHint, scaleMesh,
  triangleAdjacency, triangleNormal, type TriMesh, type Vec3,
} from '../core/mesh';
import type { SupportType } from '../core/supports';
import { evaluateScenario, factors, RESULT_VERSION } from '../core/whatif';
import { fmt, getLang, onLangChange, setLang, t, type Key } from '../i18n';
import { Viewer, type ArrowSpec } from '../viewer/viewer';
import type { PublicResult, WorkerOut } from '../worker/analysis.worker';
import { exampleBracket } from './examples';
import { importFile } from './importers';
import { Info } from './Info';
import { decodeProject, download, encodeProject, PROJECT_EXT, ProjectError, type ProjectData } from './project';
import { initialView, PrintDirSelect, ResultPanel, ViewBar, type Convergence, type ForceUnit, type ViewState } from './ResultScreen';
import {
  autoRange, axisRange, nodeLookup, probeValues, sectionView, surfaceView, type Axis, type FieldContext, type Probe,
} from './resultView';
import { loadLimits, loadMaterials, saveLimits, saveMaterials, validMaterial } from './storage';

type Tool = 'none' | SupportType | 'load';
type DirKey = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal' | 'custom';
const DIRS: DirKey[] = ['down', 'up', '+x', '-x', '+y', '-y', 'normal'];
const DIR_VEC: Record<Exclude<DirKey, 'normal' | 'custom'>, Vec3> = {
  down: [0, 0, -1], up: [0, 0, 1], '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0],
};
const LOAD_KINDS: LoadKind[] = ['force', 'remote', 'bearing', 'torque'];
const LOAD_COLORS = ['#ea7317', '#d9480f', '#f59f00', '#c2255c'];
export const SUPPORT_COLORS: Record<SupportType, string> = { fixed: '#2f6fdb', slide: '#0ca678', pin: '#7950f2' };
const SUPPORT_ICON: Record<SupportType, string> = { fixed: '📌', slide: '↔', pin: '⚙' };
const SUPPORT_TYPES: SupportType[] = ['fixed', 'slide', 'pin'];
/** neighbour-to-neighbour angle for selecting the wall of a hole */
const PIN_MIN_TOLERANCE = 25;
type ModeSel = Mode | 'custom';
const ALL_AXES: [boolean, boolean, boolean] = [true, true, true];

interface Support {
  id: number;
  type: SupportType;
  triangles: number[];
  /** fixed only: locked displacement components */
  axes: [boolean, boolean, boolean];
}

interface LoadRegion {
  id: number;
  triangles: number[];
  /** clicked triangle; the region is re-selected from it when the load kind changes */
  seed?: number;
  kind: LoadKind;
  /** force magnitude (force / remote / bearing), kg */
  kg: number;
  dir: DirKey;
  /** direction for dir = 'custom' */
  vec: Vec3;
  /** remote: point of application */
  point: Vec3 | null;
  /** torque, N·m (sign = direction of rotation) */
  torqueNm: number;
  case: number;
}

interface Model {
  name: string;
  mesh: TriMesh;
  adj: Int32Array;
  bodies: number;
  boundaryEdges: number;
  components: number;
}

/** A result together with the inputs it was computed for (identity-compared to detect edits). */
interface StoredResult {
  res: PublicResult;
  model: Model;
  supports: Support[];
  loads: LoadRegion[];
  selfWeight: boolean;
  mode: ModeSel;
  voxelTarget: number;
}

let nextId = 1;

function regionCentroidNormal(m: TriMesh, tris: number[]): { c: Vec3; n: Vec3; flatness: number } {
  const c: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0], tn: Vec3 = [0, 0, 0];
  let A = 0;
  for (const t of tris) {
    const a = triangleNormal(m, t, tn);
    for (let k = 0; k < 3; k++) {
      const v = m.indices[t * 3 + k];
      for (let d = 0; d < 3; d++) c[d] += (a / 3) * m.positions[v * 3 + d];
    }
    for (let d = 0; d < 3; d++) n[d] += a * tn[d];
    A += a;
  }
  for (let d = 0; d < 3; d++) c[d] /= A || 1;
  const l = Math.hypot(...n) || 1;
  return { c, n: [n[0] / l, n[1] / l, n[2] / l], flatness: A > 0 ? Math.hypot(...n) / A : 0 };
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function dirVector(m: TriMesh, ld: LoadRegion): Vec3 {
  if (ld.dir === 'normal') {
    let { n, flatness } = regionCentroidNormal(m, ld.triangles);
    // strongly curved or closed region: the mean normal is meaningless, use the clicked triangle
    if (flatness < 0.5 && ld.seed !== undefined) {
      n = [0, 0, 0];
      triangleNormal(m, ld.seed, n);
    }
    return [-n[0], -n[1], -n[2]];
  }
  if (ld.dir === 'custom') return norm(ld.vec);
  return DIR_VEC[ld.dir];
}

function useLang() {
  const [, force] = useState(0);
  useEffect(() => onLangChange(() => force((x) => x + 1)), []);
}

function makeModel(name: string, mesh: TriMesh, bodies: number): Model {
  return { name, mesh, adj: triangleAdjacency(mesh), bodies, ...checkMesh(mesh) };
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'model';
}

function stored<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}
function persist(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

const AXIS_VEC: Record<Axis, Vec3> = { 0: [1, 0, 0], 1: [0, 1, 0], 2: [0, 0, 1] };

/** Number of advanced settings that deviate from the essential defaults. */
function advancedCount(p: { printDir: Axis | null; loads: LoadRegion[]; supports: Support[]; mode: ModeSel }): number {
  return (p.printDir !== null ? 1 : 0) +
    p.loads.filter((l) => l.kind !== 'force' || l.dir === 'custom' || l.case > 0).length +
    p.supports.filter((s) => s.type === 'fixed' && !s.axes.every(Boolean)).length +
    (p.mode === 'custom' ? 1 : 0);
}

/** Voxel counts of the custom resolution slider (logarithmic). */
const VOXEL_MIN = 5_000, VOXEL_MAX = 600_000;
const voxelsFromSlider = (x: number) => Math.round(VOXEL_MIN * (VOXEL_MAX / VOXEL_MIN) ** x / 1000) * 1000;
const sliderFromVoxels = (v: number) => Math.log(v / VOXEL_MIN) / Math.log(VOXEL_MAX / VOXEL_MIN);

export function App() {
  useLang();
  const viewerHost = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const worker = useRef<Worker | null>(null);
  const convWorker = useRef<Worker | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [advanced, setAdvanced] = useState<boolean>(() => stored('printcheck.advanced', false));
  const [unit, setUnit] = useState<ForceUnit>(() => stored('printcheck.unit', 'kg'));
  const [model, setModel] = useState<Model | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [materials, setMaterials] = useState<Material[]>(loadMaterials);
  const [matId, setMatId] = useState<string>(() => loadMaterials()[0].id);
  const [limits, setLimits] = useState<Limits>(loadLimits);
  const [showTable, setShowTable] = useState(false);
  const [tool, setTool] = useState<Tool>('fixed');
  const [tolerance, setTolerance] = useState(15);
  const [supports, setSupports] = useState<Support[]>([]);
  const [loads, setLoads] = useState<LoadRegion[]>([]);
  const [caseNames, setCaseNames] = useState<string[]>(['1']);
  const [selfWeight, setSelfWeight] = useState(true);
  const [mode, setMode] = useState<ModeSel>('fast');
  const [voxelTarget, setVoxelTarget] = useState(80_000);
  const [printDir, setPrintDir] = useState<Axis | null>(null);
  const [running, setRunning] = useState<{ stage: string; fraction: number } | null>(null);
  const [storedRes, setStored] = useState<StoredResult | null>(null);
  const [screen, setScreen] = useState<'edit' | 'result'>('edit');
  const [view, setView] = useState<ViewState>(initialView);
  const [probes, setProbes] = useState<Probe[]>([]);
  const [conv, setConv] = useState<Convergence | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [grid, setGrid] = useState(0);

  const material = materials.find((m) => m.id === matId) ?? materials[0];
  const printVec = printDir === null ? null : AXIS_VEC[printDir];
  const unitK = advanced ? unit : 'kg';
  const nAdvanced = advancedCount({ printDir, loads, supports, mode });

  // a result stays valid as long as geometry, supports, loads, self weight and resolution are
  // unchanged; material and print direction are handled exactly by the "what if" evaluation
  const s = storedRes;
  const result =
    s && s.model === model && s.supports === supports && s.loads === loads && s.selfWeight === selfWeight &&
    s.mode === mode && (mode !== 'custom' || s.voxelTarget === voxelTarget)
      ? s.res
      : null;
  const showResult = screen === 'result' && !!result;

  // viewer lifecycle
  useEffect(() => {
    const v = new Viewer(viewerHost.current!);
    viewer.current = v;
    v.onGrid = setGrid;
    (window as unknown as { printcheckViewer: Viewer }).printcheckViewer = v;
    return () => v.dispose();
  }, []);

  useEffect(() => saveMaterials(materials), [materials]);
  useEffect(() => saveLimits(limits), [limits]);
  useEffect(() => persist('printcheck.advanced', advanced), [advanced]);
  useEffect(() => persist('printcheck.unit', unit), [unit]);
  useEffect(() => {
    if (!result && screen === 'result') setScreen('edit');
  }, [result, screen]);
  useEffect(() => setConv(null), [result]);

  const scenario = { material, limits, caseIndex: view.caseSel, factor: view.factor, printDir: printVec };
  const ev = useMemo(
    () => (result ? evaluateScenario(result.data, scenario) : null),
    [result, view.factor, view.caseSel, material, limits, printDir],
  );
  const displayCase = ev ? (view.caseSel === 'envelope' ? ev.caseIndex : view.caseSel) : 0;
  const fieldContext: FieldContext | null = ev
    ? { E: material.E, nu: material.nu, allowable: ev.allowable, layerAllowable: ev.layerAllowable, printDir: printVec }
    : null;
  const lookup = useMemo(() => (result ? nodeLookup(result.data) : null), [result]);
  const field = view.field === 'layer' && !printVec ? 'vm' : !advanced && !['vm', 'disp', 'safety'].includes(view.field) ? 'vm' : view.field;
  const range = useMemo<[number, number]>(() => {
    if (!result || !fieldContext || !ev) return [0, 1];
    if (field === 'vm') return [0, ev.maxStress || 1];
    if (field === 'disp') return [0, ev.maxDisplacement || 1];
    return autoRange(result.data, displayCase, field, factors(result.data, { ...scenario, caseIndex: displayCase }), fieldContext);
  }, [result, ev, field, displayCase, material]);

  // push markings to the viewer
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model) return;
    const arrows: ArrowSpec[] = loads.map((ld, i) => {
      const { c } = regionCentroidNormal(model.mesh, ld.triangles);
      const color = LOAD_COLORS[i % LOAD_COLORS.length];
      if (ld.kind === 'torque') {
        const ax = torqueAxis(model.mesh, ld.triangles);
        const sgn = ld.torqueNm < 0 ? -1 : 1;
        return { origin: c, dir: [ax[0] * sgn, ax[1] * sgn, ax[2] * sgn] as Vec3, color, ring: true };
      }
      if (ld.kind === 'remote' && ld.point) return { origin: ld.point, dir: dirVector(model.mesh, ld), color, link: c };
      return { origin: c, dir: dirVector(model.mesh, ld), color };
    });
    v.setMarkings(
      [
        ...supports.map((f) => ({ color: SUPPORT_COLORS[f.type], triangles: f.triangles })),
        ...loads.map((l, i) => ({ color: LOAD_COLORS[i % LOAD_COLORS.length], triangles: l.triangles })),
      ],
      showResult ? [] : arrows,
    );
  }, [model, supports, loads, showResult]);

  // result display
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model) return;
    if (!showResult || !result || !ev || !fieldContext) {
      v.setResult(null);
      v.setProbes([]);
      return;
    }
    const d = result.data;
    const f = factors(d, { ...scenario, caseIndex: displayCase });
    const [min, max] = view.scale ? [view.scale.min, view.scale.max] : range;
    const scale = { field, min, max, limits, sfBelow: view.sfBelow };
    const { colors, disp } = surfaceView(d, displayCase, f, fieldContext, scale);
    const bb = meshBBox(model.mesh);
    const size = Math.max(...[0, 1, 2].map((k) => bb.max[k] - bb.min[k]));
    const dispScale = view.deformed && ev.maxDisplacement > 0 ? (0.08 * size) / ev.maxDisplacement : 0;
    v.setResult({ positions: d.display.positions, indices: d.display.indices, colors, disp, dispScale, weakPoint: ev.weakPoint });
    if (view.section && lookup) {
      const sec = sectionView(d, lookup, view.section.axis, view.section.at, displayCase, f, fieldContext, scale);
      v.setSection({ ...view.section, ...sec });
    } else v.setSection(null);
    v.setProbes(probes.map((p, i) => ({ pos: p.pos, label: String(i + 1) })));
  }, [showResult, result, ev, view, model, material, limits, lookup, range, field, probes]);

  // picking
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.pickEnabled = !!model && tool !== 'none' && !running && !showResult;
    v.resultPickEnabled = showResult && advanced && view.probeMode;
    v.onResultPick = (verts, bary, pos) => setProbes((ps) => [...ps, { id: nextId++, verts, bary, pos }]);
    v.onPick = (tri) => {
      if (!model) return;
      const inSup = supports.find((f) => f.triangles.includes(tri));
      if (inSup) {
        setSupports(supports.filter((f) => f !== inSup));
        return;
      }
      const inLoad = loads.find((l) => l.triangles.includes(tri));
      if (inLoad) {
        setLoads(loads.filter((l) => l !== inLoad));
        return;
      }
      if (tool === 'load') {
        setLoads([...loads, {
          id: nextId++, triangles: floodSelect(model.mesh, model.adj, tri, tolerance), seed: tri, kind: 'force', kg: 1, dir: 'down',
          vec: [0, 0, -1], point: null, torqueNm: 1, case: 0,
        }]);
      } else if (tool !== 'none') {
        const sel = tool === 'pin'
          ? floodSelectHole(model.mesh, model.adj, tri, Math.max(tolerance, PIN_MIN_TOLERANCE)).triangles
          : floodSelect(model.mesh, model.adj, tri, tolerance);
        setSupports([...supports, { id: nextId++, type: tool, triangles: sel, axes: ALL_AXES }]);
      }
    };
  }, [model, tool, tolerance, supports, loads, running, showResult, advanced, view.probeMode]);

  function resetResultView(res: PublicResult) {
    setView({ ...initialView(), field: view.field === 'layer' ? 'vm' : view.field, caseSel: res.data.base.cases.length > 1 ? 'envelope' : 0 });
    setProbes([]);
  }

  function showModel(m: Model) {
    setSupports([]);
    setLoads([]);
    setCaseNames(['1']);
    setStored(null);
    setScreen('edit');
    setModel(m);
    viewer.current?.setMesh(m.mesh);
  }

  function setMesh(name: string, soup: Float32Array, bodies: number) {
    const mesh = fromSoup(soup);
    if (mesh.indices.length === 0) throw new Error('empty');
    showModel(makeModel(name, mesh, bodies));
  }

  async function openProject(file: File) {
    const p = await decodeProject(new Uint8Array(await file.arrayBuffer()));
    const m = makeModel(p.name, p.mesh, p.bodies);
    const sups: Support[] = p.supports.map((x) => ({ id: nextId++, type: x.type, triangles: x.triangles, axes: x.axes ?? ALL_AXES }));
    const lds: LoadRegion[] = p.loads.map((l) => ({
      id: nextId++, triangles: l.triangles, kg: l.kg,
      dir: ([...DIRS, 'custom'] as string[]).includes(l.dir) ? (l.dir as DirKey) : 'down',
      kind: (LOAD_KINDS as string[]).includes(l.kind ?? '') ? (l.kind as LoadKind) : 'force',
      vec: l.vec ?? [0, 0, -1], point: l.point ?? null, torqueNm: l.torqueNm ?? 1, case: l.case ?? 0, seed: typeof l.seed === 'number' && l.seed >= 0 && l.seed < p.mesh.indices.length / 3 ? l.seed : undefined,
    }));
    if (p.material && !materials.some((x) => x.id === p.material.id) && validMaterial(p.material)) setMaterials([...materials, p.material]);
    if (p.material) setMatId(p.material.id);
    const st = p.settings ?? {};
    const modeSel: ModeSel = st.mode === 'custom' ? 'custom' : p.mode;
    setModel(m);
    viewer.current?.setMesh(m.mesh);
    setSupports(sups);
    setLoads(lds);
    setCaseNames(st.caseNames?.length ? st.caseNames : ['1']);
    setSelfWeight(p.selfWeight);
    setMode(modeSel);
    if (st.voxelTarget) setVoxelTarget(st.voxelTarget);
    setPrintDir(st.printDir ?? null);
    setRunError(null);
    const res = p.result && p.result.data?.version === RESULT_VERSION ? p.result : null;
    if (p.result && !res) setImportError(t('project.oldResult'));
    if (res) {
      setStored({ res, model: m, supports: sups, loads: lds, selfWeight: p.selfWeight, mode: modeSel, voxelTarget: st.voxelTarget ?? voxelTarget });
      resetResultView(res);
      setScreen('result');
    } else {
      setStored(null);
      setScreen('edit');
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      if (file.name.toLowerCase().endsWith(PROJECT_EXT)) await openProject(file);
      else {
        const imp = await importFile(file);
        setMesh(file.name, imp.soup, imp.bodies);
      }
    } catch (e) {
      if (e instanceof ProjectError) setImportError(t(e.code === 'version' ? 'project.errorVersion' : 'project.errorFormat'));
      else setImportError(t('import.error', { msg: String((e as Error).message ?? e) }));
    } finally {
      setImporting(false);
    }
  }

  async function saveProject() {
    if (!model) return;
    const p: ProjectData = {
      name: model.name,
      mesh: model.mesh,
      bodies: model.bodies,
      material,
      limits,
      mode: mode === 'custom' ? 'fast' : mode,
      selfWeight,
      supports: supports.map((x) => ({ type: x.type, triangles: x.triangles, axes: x.axes })),
      loads: loads.map((l) => ({
        triangles: l.triangles, kg: l.kg, dir: l.dir, kind: l.kind, vec: l.vec, point: l.point ?? undefined, torqueNm: l.torqueNm, case: l.case, seed: l.seed,
      })),
      settings: { mode, voxelTarget, printDir, caseNames },
      result,
    };
    download(await encodeProject(p), baseName(model.name) + PROJECT_EXT);
  }

  function saveImage() {
    const v = viewer.current;
    if (!v || !model) return;
    const a = document.createElement('a');
    a.href = v.screenshot();
    a.download = `${baseName(model.name)}-${field}.png`;
    a.click();
  }

  function saveCsv() {
    if (!result || !fieldContext || !model) return;
    const f = factors(result.data, { ...scenario, caseIndex: displayCase });
    const lines = ['nr;x_mm;y_mm;z_mm;von_mises_MPa;s1_MPa;s3_MPa;displacement_mm;layer_MPa;safety_factor'];
    probes.forEach((p, i) => {
      const v = probeValues(result.data, displayCase, p, f, fieldContext);
      lines.push([i + 1, ...p.pos.map((x) => x.toFixed(3)), v.vm.toFixed(4), v.s1.toFixed(4), v.s3.toFixed(4), v.disp.toFixed(5),
        v.layer === null ? '' : v.layer.toFixed(4), Number.isFinite(v.sf) ? v.sf.toFixed(3) : 'inf'].join(';'));
    });
    download(new TextEncoder().encode(lines.join('\n') + '\n'), `${baseName(model.name)}-probes.csv`);
  }

  function rescale(f: number) {
    if (!model) return;
    showModel({ ...model, mesh: scaleMesh(model.mesh, f) });
  }

  function buildInput(target?: number): AnalysisInput | null {
    if (!model) return null;
    const used = Math.max(0, ...loads.map((l) => l.case)) + 1;
    return {
      mesh: model.mesh,
      material,
      mode: mode === 'custom' ? 'fast' : mode,
      targetVoxels: target ?? (mode === 'custom' ? voxelTarget : undefined),
      supports: supports.map((x) => ({ type: x.type, triangles: x.triangles, axes: x.type === 'fixed' ? x.axes : undefined })),
      loads: loads.map((l): LoadInput => ({
        triangles: l.triangles, kg: l.kg, dir: dirVector(model.mesh, l), kind: l.kind,
        point: l.kind === 'remote' ? l.point ?? undefined : undefined, torqueNm: l.torqueNm, case: l.case,
      })),
      caseNames: caseNames.slice(0, Math.max(used, 1)),
      selfWeight,
      limits,
    };
  }

  function startWorker(
    input: AnalysisInput,
    onProgress: (stage: string, fraction: number) => void,
    onDone: (r: PublicResult) => void,
    onError: (msg: string) => void,
  ): Worker {
    const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const msg = e.data;
      if (msg.type === 'progress') onProgress(msg.stage, msg.fraction);
      else {
        w.terminate();
        if (msg.type === 'done') onDone(msg.result);
        else onError(msg.code === 'generic' ? t('error.generic', { msg: msg.message }) : t(`error.${msg.code}` as Key));
      }
    };
    w.onerror = (e) => {
      w.terminate();
      onError(t('error.generic', { msg: e.message }));
    };
    w.postMessage({ type: 'run', input });
    return w;
  }

  function run() {
    const input = buildInput();
    if (!input || !model) return;
    if (supports.length === 0) {
      setRunError(t('run.needFixed'));
      return;
    }
    const anyLoad = loads.some((l) => (l.kind === 'torque' ? l.torqueNm !== 0 : l.kg > 0));
    if (!anyLoad && !selfWeight) {
      setRunError(t('run.needLoad'));
      return;
    }
    if (loads.some((l) => l.kind === 'remote' && !l.point)) {
      setRunError(t('load.needPoint'));
      return;
    }
    setRunError(null);
    const snapshot = { model, supports, loads, selfWeight, mode, voxelTarget };
    setRunning({ stage: 'voxelize', fraction: 0 });
    worker.current = startWorker(
      input,
      (stage, fraction) => setRunning({ stage, fraction }),
      (res) => {
        worker.current = null;
        setRunning(null);
        setStored({ res, ...snapshot });
        resetResultView(res);
        setScreen('result');
      },
      (msg) => {
        worker.current = null;
        setRunning(null);
        setRunError(msg);
      },
    );
  }

  function runConvergence() {
    if (!result) return;
    const v = result.voxels;
    const target = v < 250_000 ? Math.min(VOXEL_MAX, v * 2.5) : v * 0.4;
    const input = buildInput(target);
    if (!input) return;
    convWorker.current?.terminate();
    setConv({ status: 'running', fraction: 0 });
    convWorker.current = startWorker(
      input,
      (stage, fraction) => setConv({ status: 'running', fraction: stage === 'post' ? 1 : stage.startsWith('solve') ? 0.2 + 0.7 * fraction : 0.1 }),
      (res) => setConv({ status: 'done', fraction: 1, voxels: res.voxels, ev: evaluateScenario(res.data, scenario) }),
      (message) => setConv({ status: 'error', fraction: 0, message }),
    );
  }

  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setRunning(null);
  }

  function resetAdvanced() {
    setPrintDir(null);
    setLoads(loads.map((l) => ({ ...l, kind: 'force', dir: l.dir === 'custom' ? 'down' : l.dir, case: 0 })));
    setCaseNames(['1']);
    setSupports(supports.map((x) => ({ ...x, axes: ALL_AXES })));
    if (mode === 'custom') setMode('fast');
  }

  const info = useMemo(() => {
    if (!model) return null;
    const bb = meshBBox(model.mesh);
    const dims = [0, 1, 2].map((d) => bb.max[d] - bb.min[d]);
    return { dims, vol: Math.abs(meshVolume(model.mesh)), hint: scaleHint(bb), size: Math.max(...dims) };
  }, [model]);

  const lang = getLang();
  const onDropFile = (e: DragEvent) => { e.preventDefault(); setDragOver(false); onFile(e.dataTransfer?.files[0]); };
  const updLoad = (id: number, p: Partial<LoadRegion>) => setLoads(loads.map((l) => (l.id === id ? { ...l, ...p } : l)));
  const supportName = (x: Support, i: number) => `${SUPPORT_ICON[x.type]} ${t('support.n', { n: i + 1 })}`;
  const forceFactor = unitK === 'N' ? G_N_PER_KG : 1;

  const loadRow = (ld: LoadRegion, i: number) => {
    const color = LOAD_COLORS[i % LOAD_COLORS.length];
    const centroid = () => (model ? regionCentroidNormal(model.mesh, ld.triangles) : { c: [0, 0, 0] as Vec3, n: [0, 0, 1] as Vec3 });
    return (
      <div class={`load-card ${advanced ? 'adv' : ''}`} key={ld.id}>
        <div class="load">
          <span class="swatch" style={{ background: color }} />
          <strong>{t('bc.loadN', { n: i + 1 })}</strong>
          {advanced && (
            <select class="kind" value={ld.kind} aria-label={t('load.kind')}
              onChange={(e) => {
                const kind = (e.target as HTMLSelectElement).value as LoadKind;
                const patch: Partial<LoadRegion> = { kind };
                // bearing load and torque act on the whole wall of a hole / shaft, the others on the clicked face
                if (model && ld.seed !== undefined) {
                  const wall = kind === 'bearing' || kind === 'torque';
                  const wasWall = ld.kind === 'bearing' || ld.kind === 'torque';
                  if (wall !== wasWall)
                    patch.triangles = wall
                      ? floodSelectHole(model.mesh, model.adj, ld.seed, Math.max(tolerance, PIN_MIN_TOLERANCE)).triangles
                      : floodSelect(model.mesh, model.adj, ld.seed, tolerance);
                }
                if (kind === 'remote' && !ld.point) {
                  const { c, n } = centroid();
                  patch.point = [c[0] + 20 * n[0], c[1] + 20 * n[1], c[2] + 20 * n[2]].map((v) => Math.round(v * 10) / 10) as Vec3;
                }
                updLoad(ld.id, patch);
              }}>
              {LOAD_KINDS.map((k) => <option value={k}>{t(`load.${k}` as Key)}</option>)}
            </select>
          )}
          <button class="icon" title={t('bc.remove')} onClick={() => setLoads(loads.filter((l) => l.id !== ld.id))}>✕</button>
        </div>
        <div class="load">
          {ld.kind === 'torque' ? (
            <>
              <input type="number" step={0.1} value={ld.torqueNm} aria-label={t('load.torque')}
                onInput={(e) => updLoad(ld.id, { torqueNm: +(e.target as HTMLInputElement).value || 0 })} />
              <span>N·m</span>
              <Info text={t('load.torqueHelp')} />
            </>
          ) : (
            <>
              <input type="number" min={0} step={0.1} value={+(ld.kg * forceFactor).toFixed(4)} aria-label={t('load.amount')}
                onInput={(e) => updLoad(ld.id, { kg: Math.max(0, +(e.target as HTMLInputElement).value || 0) / forceFactor })} />
              <span>{unitK === 'N' ? 'N' : t('bc.kg')}</span>
              <select value={ld.dir} title={t('bc.direction')} aria-label={t('bc.direction')}
                onChange={(e) => updLoad(ld.id, { dir: (e.target as HTMLSelectElement).value as DirKey })}>
                {(advanced ? [...DIRS, 'custom' as DirKey] : DIRS).map((d) => <option value={d}>{t(`dir.${d}` as Key)}</option>)}
              </select>
            </>
          )}
        </div>
        {advanced && ld.kind !== 'torque' && ld.dir === 'custom' && (
          <VecInput label={t('load.vector')} value={ld.vec} onChange={(vec) => updLoad(ld.id, { vec })} />
        )}
        {advanced && ld.kind === 'remote' && (
          <VecInput label={t('load.point')} value={ld.point ?? [0, 0, 0]} unit="mm" onChange={(point) => updLoad(ld.id, { point })}
            help={t('load.remoteHelp')} />
        )}
        {advanced && ld.kind === 'bearing' && <p class="muted small">{t('load.bearingHelp')}</p>}
        {advanced && (
          <div class="load">
            <span class="muted">{t('cases.case')}</span>
            <select value={ld.case} aria-label={t('cases.case')} onChange={(e) => updLoad(ld.id, { case: +(e.target as HTMLSelectElement).value })}>
              {caseNames.map((n, c) => <option value={c}>{t('cases.short', { n })}</option>)}
            </select>
          </div>
        )}
      </div>
    );
  };

  const editPanel = (
    <>
      {!advanced && nAdvanced > 0 && (
        <div class="adv-chip">
          {t('adv.active', { n: nAdvanced })}
          <button class="link" onClick={() => setAdvanced(true)}>{t('adv.show')}</button>
          <button class="link" onClick={resetAdvanced}>{t('adv.reset')}</button>
        </div>
      )}
      <section>
        <h2>{t('step.import')}</h2>
        <div
          class={`drop ${dragOver ? 'over' : ''}`}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDropFile}
        >
          <div>{importing ? t('import.loading') : t('import.drop')}</div>
          <small>{t('import.formats')}</small>
          <input
            ref={fileInput}
            type="file"
            accept={`.stl,.step,.stp,.obj,.3mf,${PROJECT_EXT}`}
            hidden
            onChange={(e) => { const el = e.target as HTMLInputElement; onFile(el.files?.[0]); el.value = ''; }}
          />
        </div>
        <div class="row between">
          <button class="link" onClick={() => setMesh('bracket.stl', exampleBracket(), 1)}>{t('import.example')}</button>
          {model && <button class="link" onClick={saveProject}>💾 {t('project.save')}</button>}
        </div>
        {importError && <p class="error">{importError}</p>}
        {model && info && (
          <div class="info">
            <p>
              {t('import.info', {
                name: model.name,
                x: fmt(info.dims[0], 1), y: fmt(info.dims[1], 1), z: fmt(info.dims[2], 1),
                vol: fmt(info.vol / 1000, 1), tris: model.mesh.indices.length / 3,
              })}
            </p>
            {model.boundaryEdges > 0 && <p class="warn">{t('warn.open', { n: model.boundaryEdges })}</p>}
            {(model.components > 1 || model.bodies > 1) && (
              <p class="warn">{t('warn.multi', { n: Math.max(model.components, model.bodies) })}</p>
            )}
            {info.hint && (
              <div class="warn">
                {t(info.hint === 'tooSmall' ? 'warn.tooSmall' : 'warn.tooLarge', { size: fmt(info.size, 2) })}
                <div class="row">
                  {(info.hint === 'tooSmall' ? [10, 25.4, 1000] : [0.1, 0.001]).map((f) => (
                    <button class="small" onClick={() => rescale(f)}>
                      {t('warn.scaleBy', { f: fmt(f, f < 1 ? 3 : f === 25.4 ? 1 : 0) })}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <section>
        <h2>{t('step.material')}</h2>
        <div class="row">
          <select value={matId} onChange={(e) => setMatId((e.target as HTMLSelectElement).value)}>
            {materials.map((m) => (
              <option value={m.id}>{m.name}</option>
            ))}
          </select>
          <button class="small" onClick={() => setShowTable(true)}>{t('material.edit')}</button>
        </div>
        {advanced && (
          <div class="adv-row">
            <span>{t('layer.title')} <Info text={t('layer.help')} /></span>
            <PrintDirSelect value={printDir} onChange={setPrintDir} />
          </div>
        )}
      </section>

      <section class={model ? '' : 'disabled'}>
        <h2>{t('step.bc')} <Info text={t('bc.help')} /></h2>
        <div class="tools">
          {SUPPORT_TYPES.map((ty) => (
            <button class={tool === ty ? `active sup-${ty}` : ''} onClick={() => setTool(ty)} title={t(`support.${ty}Help` as Key)}>
              {SUPPORT_ICON[ty]} {t(`support.${ty}` as Key)}
            </button>
          ))}
          <Info text={t('support.help')} align="right" />
        </div>
        <div class="tools">
          <button class={tool === 'load' ? 'active load' : ''} onClick={() => setTool('load')}>⬇️ {t('bc.load')}</button>
          <button class={tool === 'none' ? 'active' : ''} onClick={() => setTool('none')}>👁 {t('bc.none')}</button>
        </div>
        <label class="slider">
          {t('bc.tolerance', { deg: tolerance })} <Info text={t('bc.toleranceHelp')} />
          <input type="range" min={1} max={60} value={tolerance}
            onInput={(e) => setTolerance(+(e.target as HTMLInputElement).value)} />
        </label>
        {supports.length === 0 && <p class="muted">{t('support.none')}</p>}
        {supports.map((x, i) => (
          <div class="load support" key={x.id}>
            <span class="swatch" style={{ background: SUPPORT_COLORS[x.type] }} />
            <strong>{t('support.n', { n: i + 1 })}</strong>
            <select value={x.type} aria-label={t('support.type')}
              onChange={(e) => {
                const type = (e.target as HTMLSelectElement).value as SupportType;
                setSupports(supports.map((y) => (y.id === x.id ? { ...y, type } : y)));
              }}>
              {SUPPORT_TYPES.map((ty) => <option value={ty}>{SUPPORT_ICON[ty]} {t(`support.${ty}` as Key)}</option>)}
            </select>
            {advanced && x.type === 'fixed' && (
              <span class="axes" title={t('support.axesHelp')}>
                {[0, 1, 2].map((a) => (
                  <button class={`axis ${x.axes[a] ? 'on' : ''}`} aria-pressed={x.axes[a]}
                    onClick={() => {
                      const axes = [...x.axes] as [boolean, boolean, boolean];
                      axes[a] = !axes[a];
                      if (axes.some(Boolean)) setSupports(supports.map((y) => (y.id === x.id ? { ...y, axes } : y)));
                    }}>
                    {'XYZ'[a]}
                  </button>
                ))}
              </span>
            )}
            <button class="icon" title={t('bc.remove')} onClick={() => setSupports(supports.filter((y) => y.id !== x.id))}>✕</button>
          </div>
        ))}
        {advanced && supports.some((x) => x.type === 'fixed') && <p class="muted small">{t('support.axesHelp')}</p>}
        {loads.map(loadRow)}
        {advanced && (
          <div class="row cases-row">
            <span class="muted">{t('cases.title')}: {caseNames.length}</span>
            <button class="small" onClick={() => setCaseNames([...caseNames, String(caseNames.length + 1)])}>+ {t('cases.add')}</button>
            {caseNames.length > 1 && !loads.some((l) => l.case === caseNames.length - 1) && (
              <button class="small" onClick={() => setCaseNames(caseNames.slice(0, -1))}>− {t('cases.remove')}</button>
            )}
            <Info text={t('cases.help')} align="right" />
          </div>
        )}
        <label class="check">
          <input type="checkbox" checked={selfWeight} onChange={(e) => setSelfWeight((e.target as HTMLInputElement).checked)} />
          {t('bc.selfWeight')}
        </label>
        {(supports.length > 0 || loads.length > 0) && (
          <button class="link" onClick={() => { setSupports([]); setLoads([]); }}>{t('bc.clear')}</button>
        )}
      </section>

      <section class={model ? '' : 'disabled'}>
        <h2>{t('step.run')} <Info text={t('run.help')} /></h2>
        <div class="modes">
          {((advanced ? ['fast', 'accurate', 'custom'] : ['fast', 'accurate']) as ModeSel[]).map((m) => (
            <label class={mode === m ? 'active' : ''}>
              <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
              <strong>{t(`run.${m}` as Key)}</strong>
              <small>{t(`run.${m}Help` as Key)} · ~{fmt((m === 'custom' ? voxelTarget : MODE_TARGET[m]) / 1000, 0)}k</small>
            </label>
          ))}
        </div>
        {advanced && mode === 'custom' && (
          <label class="slider">
            {t('run.voxels', { n: voxelTarget.toLocaleString() })}
            <input type="range" min={0} max={1} step={0.005} value={sliderFromVoxels(voxelTarget)}
              onInput={(e) => setVoxelTarget(voxelsFromSlider(+(e.target as HTMLInputElement).value))} />
          </label>
        )}
        {running ? (
          <div class="progress">
            <div>{t(`stage.${running.stage}` as Key)}</div>
            <div class="bar"><div style={{ width: `${Math.round(running.fraction * 100)}%` }} /></div>
            <button onClick={cancel}>{t('run.cancel')}</button>
          </div>
        ) : (
          <button class="primary" disabled={!model} onClick={run}>{t('run.start')}</button>
        )}
        {result && !running && (
          <button class="secondary" onClick={() => setScreen('result')}>{t('result.open')} →</button>
        )}
        {runError && <p class="error">{runError}</p>}
      </section>
    </>
  );

  return (
    <div class="app">
      <header>
        <div class="brand">
          <span class="logo">🧱</span>
          <div>
            <h1>{t('app.title')}</h1>
            <p>{t('app.subtitle')}</p>
          </div>
        </div>
        <div class="header-right">
          <div class="seg mode-switch" role="group" aria-label={t('adv.label')}>
            <button class={!advanced ? 'on' : ''} aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Essential</button>
            <button class={advanced ? 'on' : ''} aria-pressed={advanced} onClick={() => setAdvanced(true)}>Advanced</button>
            <Info text={t('adv.help')} align="right" />
          </div>
          {advanced && (
            <div class="seg" role="group" aria-label={t('unit.label')}>
              {(['kg', 'N'] as ForceUnit[]).map((u) => (
                <button class={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{u}</button>
              ))}
            </div>
          )}
          <Info label={t('disclaimer.badge')} text={t('disclaimer')} class="badge-warn" align="right" />
          <button class="lang" onClick={() => setLang(lang === 'de' ? 'en' : 'de')}>
            {t('lang.switch')}
          </button>
        </div>
      </header>
      <main>
        <aside class={showResult ? 'result-mode' : ''}>
          {showResult && result && ev && fieldContext ? (
            <ResultPanel
              result={result}
              ev={ev}
              view={view}
              onView={setView}
              advanced={advanced}
              unit={unitK}
              material={material}
              materials={materials}
              limits={limits}
              printDir={printDir}
              printVec={printVec}
              onPrintDir={setPrintDir}
              supportNames={(storedRes?.supports ?? supports).map(supportName)}
              probes={probes}
              onProbes={setProbes}
              fieldContext={fieldContext}
              displayCase={displayCase}
              conv={conv}
              onConvergence={runConvergence}
              onMaterial={setMatId}
              onBack={() => { setView({ ...view, probeMode: false }); setScreen('edit'); }}
              onSave={saveProject}
              onImage={saveImage}
              onCsv={saveCsv}
            />
          ) : editPanel}
        </aside>

        <div class="stage">
          <div class="viewer" ref={viewerHost}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDrop={onDropFile} />
          {!model && <div class="empty">{t('import.drop')}</div>}
          {model && grid > 0 && <div class="grid-label">{t('view.grid', { mm: fmt(grid, grid < 1 ? 1 : 0) })}</div>}
          {showResult && result && ev && (
            <ViewBar view={{ ...view, field }} onView={setView} ev={ev} limits={limits} advanced={advanced}
              layerActive={!!printVec} range={range} axisRange={(a) => axisRange(result.data, a)} />
          )}
          {showResult && advanced && view.probeMode && <div class="probe-hint">{t('probe.hint')}</div>}
        </div>
      </main>
      <footer>{t('footer')}</footer>

      {showTable && (
        <MaterialTable
          materials={materials}
          limits={limits}
          advanced={advanced}
          onChange={setMaterials}
          onLimits={setLimits}
          onClose={() => setShowTable(false)}
        />
      )}
    </div>
  );
}

function VecInput(p: { label: string; value: Vec3; unit?: string; help?: string; onChange: (v: Vec3) => void }) {
  return (
    <div class="load vec">
      <span class="muted">{p.label}</span>
      {[0, 1, 2].map((k) => (
        <input type="number" step={p.unit ? 1 : 0.1} value={p.value[k]} aria-label={`${p.label} ${'xyz'[k]}`}
          onInput={(e) => {
            const v = [...p.value] as Vec3;
            v[k] = +(e.target as HTMLInputElement).value || 0;
            p.onChange(v);
          }} />
      ))}
      {p.unit && <span>{p.unit}</span>}
      {p.help && <Info text={p.help} align="right" />}
    </div>
  );
}

function MaterialTable(props: {
  materials: Material[];
  limits: Limits;
  advanced: boolean;
  onChange: (m: Material[]) => void;
  onLimits: (l: Limits) => void;
  onClose: () => void;
}) {
  const fields: { key: keyof Material; label: Key; step: number }[] = [
    { key: 'E', label: 'material.E', step: 100 },
    { key: 'nu', label: 'material.nu', step: 0.01 },
    { key: 'density', label: 'material.density', step: 0.01 },
    { key: 'strength', label: 'material.strength', step: 1 },
    { key: 'reduction', label: 'material.reduction', step: 0.05 },
    ...(props.advanced ? [{ key: 'layer' as keyof Material, label: 'material.layer' as Key, step: 0.05 }] : []),
  ];
  const update = (id: string, key: keyof Material, value: number) => {
    const next = props.materials.map((m) => (m.id === id ? { ...m, [key]: value } : m));
    if (next.every(validMaterial)) props.onChange(next);
  };
  return (
    <div class="modal" onClick={props.onClose}>
      <div class="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{t('material.edit')}</h2>
        <table class="mat">
          <thead>
            <tr><th>{t('material.name')}</th>{fields.map((f) => <th>{t(f.label)}</th>)}</tr>
          </thead>
          <tbody>
            {props.materials.map((m) => (
              <tr>
                <td>{m.name}</td>
                {fields.map((f) => (
                  <td>
                    <input type="number" step={f.step} value={(m[f.key] as number | undefined) ?? DEFAULT_LAYER_FACTOR}
                      onChange={(e) => update(m.id, f.key, +(e.target as HTMLInputElement).value)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p class="help">{t('material.reduction')} <Info text={t('material.reductionHelp')} /></p>
        <h3>{t('limits.title')} <Info text={t('limits.help')} /></h3>
        <div class="row">
          <label>{t('limits.green')} <input type="number" step={0.1} min={0.1} value={props.limits.green}
            onChange={(e) => { const g = +(e.target as HTMLInputElement).value; if (g > 0 && g >= props.limits.yellow) props.onLimits({ ...props.limits, green: g }); }} /></label>
          <label>{t('limits.yellow')} <input type="number" step={0.1} min={0.1} value={props.limits.yellow}
            onChange={(e) => { const y = +(e.target as HTMLInputElement).value; if (y > 0 && y <= props.limits.green) props.onLimits({ ...props.limits, yellow: y }); }} /></label>
        </div>
        <div class="row end">
          <button onClick={() => { props.onChange(DEFAULT_MATERIALS.map((m) => ({ ...m }))); props.onLimits({ green: 2, yellow: 1.2 }); }}>
            {t('material.reset')}
          </button>
          <button class="primary" onClick={props.onClose}>{t('material.close')}</button>
        </div>
      </div>
    </div>
  );
}
