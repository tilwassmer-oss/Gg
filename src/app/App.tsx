import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AnalysisInput, AnalysisPart, Mode, TopologyResult } from '../core/analysis';
import { binaryStl, type TopoOptions } from '../core/topopt';
import { DesignPanel } from './DesignPanel';
import { Confirm } from './Confirm';
import { toolCursor } from './cursors';
import { DesignSetupPanel, type Gizmo } from './DesignSetupPanel';
import { defaultDesignSetup, designSpaceMesh, type DesignSetup } from '../core/gd/setup';
import { make3mf } from '../core/gd/threemf';
import { dequantize, paretoFront, quantize, studyCount, studyVariants, type StudyParams } from '../core/gd/study';
import { designSurface } from '../core/topopt';
import { exactDesign } from '../core/gd/geometry';
import { TAG_KEEP } from '../core/gd/pipeline';
import { loadManifold } from '../worker/manifold';
import { voxelSurface } from '../core/topopt';
import { renderThumbnail } from '../viewer/thumbnail';
import { StudyPanel, StudySetup, type StudyCard } from './StudyPanel';
import { transferRegion } from '../core/transfer';
import { Guide } from './Guide';
import { MODE_TARGET } from '../core/analysis';
import { contactTriangles } from '../core/contact';
import type { Limits } from '../core/evaluate';
import type { PrintStructure } from '../core/fill';
import { torqueAxis, type LoadInput, type LoadKind } from '../core/loads';
import { allowableStress, compressionRatio, DEFAULT_LAYER_FACTOR, DEFAULT_MATERIALS, G_N_PER_KG, isFdm, layerAllowable, printable, withCategory, type Material } from '../core/materials';
import {
  checkMesh, floodSelect, floodSelectHole, fromSoup, meshBBox, meshVolume, mergeMeshes, refineMesh, scaleHint, scaleMesh,
  subMesh, triangleAdjacency, triangleComponents, triangleNormal, type TriMesh, type Vec3,
} from '../core/mesh';
import { BED_PRESETS, type BedKey, type SupportType } from '../core/supports';
import { bucklingModeData, evaluateScenario, factors, loadScaling, nonlinearStepData, READABLE_RESULT_VERSIONS, scaleResult, type ScalableLoad } from '../core/whatif';
import { fmt, getLang, onLangChange, setLang, t, help, type Key } from '../i18n';
import { Viewer, type ArrowSpec, type Marking } from '../viewer/viewer';
import { detailTier, MODEL_DETAIL, RESULT_DETAIL } from '../viewer/detail';
import type { PublicResult, WorkerIn, WorkerOut } from '../worker/analysis.worker';
import { exampleBracket } from './examples';
import { importFile } from './importers';
import { matDesc, matName } from './materialText';
import { analysisPrint, DEFAULT_FILL, layerDirection, legacyFillEnabled, presetOf, PRINT_PRESETS, samePrint, type PrintPreset } from './printSetup';
import { Info } from './Info';
import { RunningModal, type RunState } from './RunningModal';
import { regionCentroidNormal, SUPPORT_COLORS, supportGlyph } from './glyphs';
import { combine, commit, discRegion, emptyHistory, fillHoles, meshEps, redo, undo, type SelectMode, type SelHistory } from './selection';
import { Icon, StepIcon, type IconName } from './icons';
import { decodeProject, download, encodeProject, isProjectFile, PROJECT_EXT, ProjectError, type ProjectData, type ProjectVariant, type StoredVariant } from './project';
import { accuracyNote, describeResult, initialView, ResultPanel, ViewBar, type BandView, type ForceUnit, type SaveKind, type ViewState } from './ResultScreen';
import { reportHtml, valuesCsv, type ReportValue } from './report';
import { bandLevels, convergenceBand } from '../core/convergence';
import {
  ADVANCED_FIELDS, autoRange, axisRange, BASIC_FIELDS, deformScale, displayExcluded, nodeLookup, probeValues, sectionView, surfaceView, type FieldContext, type Probe,
} from './resultView';
import { loadLimits, loadMaterials, saveLimits, saveMaterials, validMaterial } from './storage';

type LoadShape = 'face' | 'point' | 'circle';
type Tool = 'none' | SupportType | LoadShape | 'bed' | 'keep';
type DirKey = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal' | 'custom';
const DIRS: DirKey[] = ['down', 'up', '+x', '-x', '+y', '-y', 'normal'];
const DIR_VEC: Record<Exclude<DirKey, 'normal' | 'custom'>, Vec3> = {
  down: [0, 0, -1], up: [0, 0, 1], '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0],
};
const LOAD_KINDS: LoadKind[] = ['force', 'remote', 'bearing', 'torque'];
const LOAD_COLORS = ['#ea7317', '#d9480f', '#f59f00', '#c2255c'];
/** brush / lasso draft before it becomes a support or load */
const DRAFT_COLOR = '#facc15';
export { SUPPORT_COLORS };
const SUPPORT_ICON: Record<SupportType, IconName> = { fixed: 'fixed', slide: 'slide', pin: 'pin' };
const SUPPORT_TYPES: SupportType[] = ['fixed', 'slide', 'pin'];
const SHAPE_ICON: Record<LoadShape, IconName> = { face: 'face', point: 'point', circle: 'circle' };
/** neighbour-to-neighbour angle for selecting the wall of a hole */
const PIN_MIN_TOLERANCE = 25;
const ALL_AXES: [boolean, boolean, boolean] = [true, true, true];
/** load input of a counterpart: rigid stamp or a bedding of the material */
function viaOf(l: { via: 'direct' | BedKey; kind: LoadKind; shape: LoadShape }): LoadInput['via'] {
  if (l.via === 'direct' || l.shape === 'point' || (l.shape === 'face' && l.kind !== 'force')) return undefined;
  const p = BED_PRESETS[l.via];
  return p ? { E: p.E, nu: p.nu } : { E: 0, nu: 0, rigid: true };
}
/** counterpart of new supports: steel (compliant) – a rigid clamp gives singular stress peaks at its rim */
const DEFAULT_BED: BedKey = 'steel';
const ACCENT = { essential: '#0d9488', advanced: '#2563eb', gdEssential: '#db2777', gdAdvanced: '#9333ea' };
/** the two programs: "Festigkeit prüfen" (strength check) and "Generatives Design" */
type AppKind = 'check' | 'gd';
/** program chosen in the address (?app=check / ?app=gd), else the start screen asks */
function initialApp(): AppKind | null {
  const a = new URLSearchParams(location.search).get('app');
  return a === 'check' || a === 'gd' ? a : null;
}

type Role = 'test' | 'env' | 'remove';
interface Body {
  id: number;
  name: string;
  mesh: TriMesh;
  role: Role | null;
  /** own material of a test body (review D2.4); absent = the main material */
  matId?: string;
  /** reopened project: the body is already part of the merged model mesh (only its material is kept) */
  inMain?: boolean;
}
const BODY_COLORS = ['#94a3b8', '#a78bfa', '#f472b6', '#60a5fa', '#fbbf24', '#34d399', '#f87171', '#22d3ee'];
const ROLE_COLOR: Record<Role, string> = { test: '#0d9488', env: '#cbd5e1', remove: '#fecaca' };

interface Support {
  id: number;
  type: SupportType;
  triangles: number[];
  /** fixed only: locked displacement components */
  axes: [boolean, boolean, boolean];
  /** counterpart: rigid or a compliant material (elastic bedding) */
  bed: BedKey;
}

interface LoadRegion {
  id: number;
  triangles: number[];
  /** clicked triangle; the region is re-selected from it when the load kind changes */
  seed?: number;
  shape: LoadShape;
  /** point / circle: centre on the surface and radius (mm, 0 = point) */
  center?: Vec3;
  radius: number;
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
  /** force: introduced directly (uniform traction) or through a counterpart */
  via: 'direct' | BedKey;
}

interface Model {
  name: string;
  mesh: TriMesh;
  adj: Int32Array;
  boundaryEdges: number;
  components: number;
}

/** A result together with the inputs it was computed for (identity-compared to detect edits). */
/** Material list grouped for the selection: FDM plastics, resin plastics, metals (empty groups left out). */
function materialGroups(list: Material[]): { label: Key; items: Material[] }[] {
  const groups: { label: Key; items: Material[] }[] = [
    { label: 'material.group.fdm', items: list.filter((m) => isFdm(m)) },
    { label: 'material.group.resin', items: list.filter((m) => m.category === 'plastic' && !isFdm(m)) },
    { label: 'material.group.metal', items: list.filter((m) => m.category === 'metal') },
  ];
  return groups.filter((g) => g.items.length > 0);
}

interface StoredResult {
  res: PublicResult;
  model: Model;
  supports: Support[];
  loads: LoadRegion[];
  selfWeight: boolean;
  target: number;
  /** print structure the result was computed with (null = solid) */
  print: PrintStructure | null;
  /** input of the run, for the extra levels of the convergence band (absent after reopening a project) */
  input?: AnalysisInput;
  /** bodies with their own material and the main material ('' = one material) */
  partsKey: string;
}

/** Extra levels of the automatic convergence band, computed in the background for one stored result. */
interface BandRun {
  key: StoredResult;
  status: 'running' | 'done' | 'error';
  levels: PublicResult[];
}

let nextId = 1;

/** ?threads=N limits the solver threads (e.g. 1 to compare with the single-threaded solver) */
const THREADS = (() => {
  const n = Number(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('threads'));
  return Number.isInteger(n) && n > 0 ? n : undefined;
})();

/** identity of a triangle selection (arrays are replaced, never mutated, when a region changes) */
const regionIds = new WeakMap<number[], number>();
let nextRegion = 1;
function regionId(tris: number[]): number {
  let id = regionIds.get(tris);
  if (id === undefined) regionIds.set(tris, (id = nextRegion++));
  return id;
}

/** loads reduced to case, magnitude and everything else (for rescaling a result instead of recomputing) */
function scalableLoads(ls: LoadRegion[]): ScalableLoad[] {
  return ls.map((l) => {
    const torque = l.kind === 'torque';
    return {
      case: l.case,
      magnitude: torque ? l.torqueNm : l.kg,
      key: JSON.stringify([regionId(l.triangles), l.shape, l.center ?? null, l.radius, l.kind, l.dir,
        l.dir === 'custom' ? l.vec : null, l.kind === 'remote' ? l.point : null]),
    };
  });
}



function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function seedNormal(m: TriMesh, ld: LoadRegion): Vec3 {
  const n: Vec3 = [0, 0, 0];
  if (ld.seed !== undefined) triangleNormal(m, ld.seed, n);
  else return regionCentroidNormal(m, ld.triangles).n;
  return n;
}

function dirVector(m: TriMesh, ld: LoadRegion): Vec3 {
  if (ld.dir === 'normal') {
    let { n, flatness } = regionCentroidNormal(m, ld.triangles);
    // point loads and strongly curved regions: use the clicked triangle
    if ((ld.shape !== 'face' || flatness < 0.5) && ld.seed !== undefined) n = seedNormal(m, ld);
    return [-n[0], -n[1], -n[2]];
  }
  if (ld.dir === 'custom') return norm(ld.vec);
  return DIR_VEC[ld.dir];
}

function useLang() {
  const [, force] = useState(0);
  useEffect(() => onLangChange(() => force((x) => x + 1)), []);
}

function triCentroid(m: TriMesh, t: number): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) c[a] += m.positions[m.indices[t * 3 + k] * 3 + a] / 3;
  return c;
}
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function makeModel(name: string, mesh: TriMesh): Model {
  return { name, mesh, adj: triangleAdjacency(mesh), ...checkMesh(mesh) };
}

/** largest voxel count of a topology optimisation (each design iteration is a full solve) */
const TOPO_MAX_VOXELS = 100_000;
/** mode B (least material for a safety factor) solves twice per iteration: a smaller grid */
const TOPO_LIGHT_MAX_VOXELS = 60_000;
/** above this file size (MB) saving a study offers to keep only the Pareto variants */
const STUDY_SAVE_MB = 50;

/** one variant of a study: its card and, once computed (or rebuilt from a project), the run behind it */
interface StudyVariant extends StudyCard {
  run?: DesignRun;
  /** from a project: densities to rebuild the shape from */
  stored?: StoredVariant;
}

/** the last optimisation: its result, what it was run with and the automatic strength check of its shape */
interface DesignRun {
  res: TopologyResult & { threads?: number };
  model: { name: string };
  supportsKey: string;
  loadsKey: string;
  volume: number;
  mode: 'stiff' | 'light';
  sfTarget: number;
  check?: { state: 'running' | 'done' | 'error'; sf?: number };
}
/** quick choices of the step-by-step guide (the full table stays one click away) */
const GUIDE_MATERIALS = ['pla', 'petg', 'abs', 'resin', 's235', 'al6061'];
/** display detail of this device (more triangles on fast machines) */
const TIER = detailTier();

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

/** Number of advanced settings that deviate from the essential defaults. */
function advancedCount(p: { loads: LoadRegion[]; supports: Support[] }): number {
  return p.loads.filter((l) => l.kind !== 'force' || l.dir === 'custom' || l.case > 0 || l.shape === 'circle').length +
    p.supports.filter((s) => s.type === 'fixed' && !s.axes.every(Boolean)).length;
}

/** Voxel counts of the advanced resolution slider (logarithmic). */
const VOXEL_MIN = 20_000, VOXEL_MAX = 600_000, VOXEL_DEFAULT = 100_000;
const voxelsFromSlider = (x: number) => Math.round(VOXEL_MIN * (VOXEL_MAX / VOXEL_MIN) ** x / 1000) * 1000;
const sliderFromVoxels = (v: number) => Math.log(v / VOXEL_MIN) / Math.log(VOXEL_MAX / VOXEL_MIN);

/** Rough run time in seconds (measured on one thread: ~40 µs per voxel for the linear solve; buckling about doubles
 * it, the non-linear analysis repeats the solve for every load step). `speed` corrects it with earlier runs on this
 * device (measured / estimated). */
export function estimateRunSeconds(voxels: number, o: { buckling: boolean; refine: boolean; plastic: boolean; geometric: boolean }, speed = 1): number {
  const nl = o.plastic && o.geometric ? 30 : o.plastic ? 24 : o.geometric ? 14 : 0;
  return 4e-5 * voxels * (1 + (o.buckling ? 1.1 : 0) + (o.refine ? 0.3 : 0) + nl) * speed;
}
/** runs from this estimate on ask first (advanced only) */
const LONG_RUN_S = 60;

/** Bodies of an imported file: one per file body; a single soup is split into its shells. */
function bodiesFromParts(parts: { name: string; soup: Float32Array }[], fileName: string): Body[] {
  const out: Body[] = [];
  const add = (name: string, mesh: TriMesh) => {
    if (mesh.indices.length > 0) out.push({ id: nextId++, name, mesh, role: null });
  };
  if (parts.length === 1) {
    const mesh = fromSoup(parts[0].soup);
    const { label, count } = triangleComponents(mesh);
    if (count <= 1) add(parts[0].name || fileName, mesh);
    else {
      const groups: number[][] = Array.from({ length: count }, () => []);
      for (let tr = 0; tr < label.length; tr++) groups[label[tr]].push(tr);
      groups.forEach((g, i) => {
        const sm = subMesh(mesh, g);
        add(t('bodies.n', { n: i + 1 }), meshVolume(sm) < 0 ? fromSoup(soupOf(sm)) : sm);
      });
    }
  } else parts.forEach((p, i) => add(p.name || t('bodies.n', { n: i + 1 }), fromSoup(p.soup)));
  return out;
}

function soupOf(m: TriMesh): Float32Array {
  const s = new Float32Array(m.indices.length * 3);
  for (let i = 0; i < m.indices.length; i++) for (let d = 0; d < 3; d++) s[i * 3 + d] = m.positions[m.indices[i] * 3 + d];
  return s;
}

function modelSize(m: TriMesh): number {
  const bb = meshBBox(m);
  return Math.max(...[0, 1, 2].map((d) => bb.max[d] - bb.min[d])) || 1;
}

export function App() {
  useLang();
  const viewerHost = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const worker = useRef<Worker | null>(null);
  const bandWorker = useRef<Worker | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [advanced, setAdvanced] = useState<boolean>(() => stored('printcheck.advanced', false));
  const [app, setApp] = useState<AppKind | null>(initialApp);
  const gd = app === 'gd';
  const [dark, setDark] = useState<boolean>(() =>
    stored<boolean | null>('printcheck.dark', null) ?? (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches));
  useEffect(() => {
    persist('printcheck.dark', dark);
    document.documentElement.classList.toggle('dark', dark);
    viewer.current?.setTheme(dark);
  }, [dark]);
  const [unit, setUnit] = useState<ForceUnit>(() => stored('printcheck.unit', 'kg'));
  const [fileName, setFileName] = useState('');
  const [bodies, setBodies] = useState<Body[]>([]);
  const [assigning, setAssigning] = useState(false);
  const [model, setModel] = useState<Model | null>(null);
  const [importing, setImporting] = useState(false);
  const objFile = useRef<File | null>(null);
  const [yUp, setYUp] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [materials, setMaterials] = useState<Material[]>(loadMaterials);
  const [matId, setMatId] = useState<string>(() => loadMaterials()[0].id);
  const [limits, setLimits] = useState<Limits>(loadLimits);
  const [showTable, setShowTable] = useState(false);
  const [tool, setTool] = useState<Tool>('fixed');
  const [tolerance, setTolerance] = useState(15);
  const [circleD, setCircleD] = useState(10);
  // brush / lasso selection draft (D5.2)
  const [selMode, setSelMode] = useState<SelectMode>('click');
  const [brushD, setBrushD] = useState(6);
  const [eraser, setEraser] = useState(false);
  const [sel, setSel] = useState<SelHistory>(emptyHistory);
  /** selection while a brush stroke is in progress (committed as one undo step when the stroke ends) */
  const [liveSel, setLiveSel] = useState<number[] | null>(null);
  const strokeSet = useRef<Set<number> | null>(null);
  const selRef = useRef(sel);
  selRef.current = sel;
  const [supports, setSupports] = useState<Support[]>([]);
  const [loads, setLoads] = useState<LoadRegion[]>([]);
  const [caseNames, setCaseNames] = useState<string[]>(['1']);
  const [selfWeight, setSelfWeight] = useState(true);
  // review D2.1: solve the region around the weak point again with a finer grid
  const [refine, setRefine] = useState(true);
  // non-linear analysis up to failure: plasticity / large deformations and the load case that is increased
  const [buckling, setBuckling] = useState(true);
  const [nl, setNl] = useState<{ plastic: boolean; geometric: boolean; caseIndex: number }>({ plastic: false, geometric: false, caseIndex: 0 });
  const [mode, setMode] = useState<Mode>('fast');
  const [voxelTarget, setVoxelTarget] = useState(VOXEL_DEFAULT);
  const [printed, setPrinted] = useState(false);
  const [printVec, setPrintVec] = useState<Vec3>([0, 0, 1]);
  const [fill, setFill] = useState<PrintStructure>(DEFAULT_FILL);
  const [fillEnabled, setFillEnabled] = useState(false);
  const [running, setRunning] = useState<RunState | null>(null);
  const runInput = useRef<AnalysisInput | null>(null);
  const [storedRes, setStored] = useState<StoredResult | null>(null);
  const [screen, setScreen] = useState<'edit' | 'result' | 'design' | 'study'>('edit');
  // step-by-step guide, offered after each import (the key restarts it for a new model)
  const [guide, setGuide] = useState(0);
  // generative design: share of the material to keep, the last design and whether the original part is shown
  // the design set-up (v2): space, keep / keep-free zones, symmetry, weights; its share of material is the slider
  const [dsetup, setDsetup] = useState<DesignSetup>(() => defaultDesignSetup());
  const topoVol = dsetup.volume;
  const setTopoVol = (v: number) => setDsetup((x) => ({ ...x, volume: v }));
  const [shapeSel, setShapeSel] = useState(-1);
  const [gizmo, setGizmo] = useState<Gizmo>('translate');
  const gdImportKind = useRef<'space' | 'avoid'>('avoid');
  /** set-up read from a project, applied when its model is shown */
  const pendingSetup = useRef<DesignSetup | null>(null);
  // generative design checked as a model of its own: the original set-up to go back to, the voxel size of the check
  const [origin, setOrigin] = useState<{ bodies: Body[]; model: Model; supports: Support[]; loads: LoadRegion[]; fileName: string; h: number; lost: number; dsetup: DesignSetup } | null>(null);
  const [pendingRun, setPendingRun] = useState(false);
  const [design, setDesign] = useState<DesignRun | null>(null);
  /** strength check of the optimised shape, run right after each optimisation */
  const checkWorker = useRef<Worker | null>(null);
  /** resolves a check that is cut off (cancel, new run) */
  const checkStop = useRef<(() => void) | null>(null);
  // variant study (phase 5): parameter lists, the variants, the one shown, whether the open design came from it
  const [studyOn, setStudyOn] = useState(false);
  const [studyParams, setStudyParams] = useState<StudyParams>({ mode: 'stiff', values: [0.25, 0.35], rMins: [null], materials: [] });
  const [study, setStudy] = useState<{ variants: StudyVariant[]; model: { name: string } } | null>(null);
  const [studySel, setStudySel] = useState(-1);
  const [fromStudy, setFromStudy] = useState(false);
  const [studyNote, setStudyNote] = useState<string | null>(null);
  const studyAbort = useRef(false);
  /** rejects the running optimisation promise when it is cancelled */
  const topoStop = useRef<(() => void) | null>(null);
  /** study read from a project, applied when its model is shown */
  const pendingStudy = useRef<{ variants: StudyVariant[] } | null>(null);
  const [showPart, setShowPart] = useState(true);
  const runTopo = useRef<TopoOptions | null>(null);
  useEffect(() => {
    const shown = screen === 'design' && design ? design.res.surface
      : screen === 'study' && study && studySel >= 0 ? study.variants[studySel]?.run?.res.surface ?? null : null;
    viewer.current?.setDesign(shown, showPart);
  }, [screen, design, showPart, model, dark, study, studySel]);
  // design set-up over the model (edit screen, generative design section visible)
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    const on = advanced && !!model && screen === 'edit';
    if (!on) { v.setDesignZones(null); return; }
    const css = getComputedStyle(document.documentElement);
    const col = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
    v.onShapeChange = (i, sh) => setDsetup((x) => ({ ...x, avoid: { ...x.avoid, shapes: x.avoid.shapes.map((o, j) => (j === i ? sh : o)) } }));
    v.setDesignZones({
      keepTris: dsetup.keep.faces.flatMap((f) => f.triangles), shapes: dsetup.avoid.shapes, selected: shapeSel, gizmo,
      avoidBodies: dsetup.avoid.bodies.map((b) => b.mesh), space: model ? designSpaceMesh(model.mesh, dsetup) : null,
      keepColor: col('--gd-keep', '#16a34a'), avoidColor: col('--gd-avoid', '#dc2626'), spaceColor: col('--gd-space', '#6366f1'),
    });
  }, [dsetup, shapeSel, gizmo, advanced, model, screen, dark]);
  // leaving or reloading the page with a model loaded asks first (the browser shows its own question)
  useEffect(() => {
    if (!model) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [model]);
  // a new model: picked faces and shapes belong to the old one (a project brings its own set-up)
  useEffect(() => {
    const next = pendingSetup.current;
    pendingSetup.current = null;
    setDsetup((x) => next ?? { ...defaultDesignSetup(x.volume), mode: x.mode, sfTarget: x.sfTarget, rMin: x.rMin, symmetry: x.symmetry });
    setShapeSel(-1);
    // a project brings its study; the study stays while one of its shapes is checked as a model and after going back
    const ps = pendingStudy.current;
    pendingStudy.current = null;
    const checking = !!origin && model !== origin.model;
    setStudy((prev) => (ps && model ? { variants: ps.variants, model } : prev && (checking || prev.model === model) ? prev : null));
  }, [model]);
  // the study varies the share of material (A) or the safety factor (B), as the chosen goal
  useEffect(() => {
    setStudyParams((x) => (x.mode === dsetup.mode ? x : { ...x, mode: dsetup.mode, values: dsetup.mode === 'stiff' ? [0.25, 0.35] : [1.5, 2] }));
  }, [dsetup.mode]);
  const [view, setView] = useState<ViewState>(() => initialView());
  const [probes, setProbes] = useState<Probe[]>([]);
  const [band, setBand] = useState<BandRun | null>(null);
  // progress separately: re-evaluating the levels on every progress tick would block the page
  const [bandFraction, setBandFraction] = useState(0);
  const [runError, setRunError] = useState<string | null>(null);
  /** rejected click (e.g. a pin on a face that is no hole), shown under the tools */
  const [showUnmapped, setShowUnmapped] = useState(false);
  const [pickError, setPickErrorState] = useState<{ msg: string; at: 'support' | 'load' } | null>(null);
  const setPickError = (msg: string | null, at: 'support' | 'load' = 'support') => setPickErrorState(msg ? { msg, at } : null);
  const [dragOver, setDragOver] = useState(false);
  const [grid, setGrid] = useState(0);

  const material = materials.find((m) => m.id === matId) ?? materials[0];
  // 3D printing only for plastics; walls & infill only for FDM plastics. The settings stay when switching material.
  const printAvailable = printable(material);
  // memoised: a new array on every render would recompute the material comparison (and the band) each time
  const layerVec = useMemo(() => layerDirection(material, printed, printVec), [material.category, printed, printVec]);
  const print = analysisPrint({ material, printed, fillEnabled, fill });
  const unitK = advanced ? unit : 'kg';
  const nAdvanced = advancedCount({ loads, supports });
  const target = advanced ? voxelTarget : MODE_TARGET[mode];
  const envBodies = useMemo(() => bodies.filter((b) => b.role === 'env'), [bodies]);
  // bodies with their own material (review D2.4)
  const testCount = bodies.filter((b) => b.role === 'test').length;
  const parts = useMemo<AnalysisPart[]>(() => bodies.flatMap((b) => {
    if (b.role !== 'test' || !b.matId || b.matId === material.id) return [];
    const m = materials.find((x) => x.id === b.matId);
    return m ? [{ name: b.name, mesh: b.mesh, material: m }] : [];
  }), [bodies, materials, material]);
  const partsKey = parts.length
    ? JSON.stringify([material.id, material.E, material.nu, material.density, ...parts.map((p) => [p.name, p.material.id, p.material.E, p.material.nu, p.material.density])])
    : '';
  const accent = gd ? (advanced ? ACCENT.gdAdvanced : ACCENT.gdEssential) : advanced ? ACCENT.advanced : ACCENT.essential;

  // a result stays valid as long as geometry, supports, loads and self weight are unchanged; material and print
  // direction are handled exactly by the evaluation. A different resolution (or switching Essential/Advanced) keeps
  // the result – "Neu berechnen" uses the new one.
  // Only load magnitudes changed (same ratio within each case): the result is rescaled instead of recomputed.
  const s = storedRes;
  const sameSetup = !!s && s.model === model && s.supports === supports && s.selfWeight === selfWeight && samePrint(s.print, print) &&
    s.partsKey === partsKey;
  const lambda = useMemo(
    () => (!s || !sameSetup || s.loads === loads ? null : loadScaling(scalableLoads(s.loads), scalableLoads(loads), s.res.data.base.cases.length)),
    [s, sameSetup, loads],
  );
  const scaled = useMemo(() => (s && lambda ? { ...s.res, data: scaleResult(s.res.data, lambda) } : null), [s, lambda]);
  const result = sameSetup ? (s!.loads === loads ? s!.res : scaled) : null;
  const showResult = !gd && screen === 'result' && !!result;
  const areaTool = tool === 'fixed' || tool === 'slide' || tool === 'face';
  const areaSelect = selMode !== 'click' && areaTool && !!model && !running && !showResult && !assigning;
  const draftTris = liveSel ?? sel.present;

  // viewer lifecycle
  useEffect(() => {
    const v = new Viewer(viewerHost.current!);
    viewer.current = v;
    v.setTheme(dark);
    v.onGrid = setGrid;
    (window as unknown as { breakpointViewer: Viewer }).breakpointViewer = v;
    return () => v.dispose();
  }, []);

  useEffect(() => saveMaterials(materials), [materials]);
  useEffect(() => saveLimits(limits), [limits]);
  useEffect(() => persist('printcheck.advanced', advanced), [advanced]);
  useEffect(() => persist('printcheck.unit', unit), [unit]);
  useEffect(() => {
    if (!result && screen === 'result') setScreen('edit');
  }, [result, screen]);
  useEffect(() => {
    if (!advanced && (tool === 'circle')) setTool('face');
  }, [advanced]);

  const scenario = { material, limits, caseIndex: view.caseSel, factor: advanced ? view.factor : 1, printDir: layerVec };
  // with a non-linear analysis of this case and material the rating uses its failure load (Evaluation.basis)
  const ev = useMemo(
    () => (result ? evaluateScenario(result.data, scenario) : null),
    [result, view.factor, view.caseSel, material, limits, printed, printVec, advanced],
  );
  // a load step of the non-linear analysis is shown: the views use its fields (factor 1, its case)
  const nlRes = result?.data.nonlinear;
  const stepShown = !!nlRes && view.nlStep !== null && nlRes.steps.length > 0;
  const linCase = ev ? (view.caseSel === 'envelope' ? ev.caseIndex : view.caseSel) : 0;
  // or the buckling mode of the displayed case (displacement only)
  const modeData = useMemo(
    () => (result && view.bkMode && !stepShown ? bucklingModeData(result.data, linCase) : null),
    [result, view.bkMode, stepShown, linCase],
  );
  const special = stepShown || !!modeData;
  const viewData = useMemo(
    () => (result ? (stepShown ? nonlinearStepData(result.data, view.nlStep!) : modeData ?? result.data) : null),
    [result, stepShown, view.nlStep, modeData],
  );
  const viewScenario = stepShown ? { ...scenario, caseIndex: nlRes!.caseIndex, factor: 1 } : modeData ? { ...scenario, caseIndex: linCase, factor: 1 } : scenario;
  const evView = useMemo(
    () => (viewData && ev ? (special ? evaluateScenario(viewData, viewScenario) : ev) : null),
    [viewData, ev, special, material, limits, printed, printVec],
  );
  const displayCase = stepShown ? nlRes!.caseIndex : linCase;
  // convergence band: the extra levels evaluated for the same scenario (and the same load scaling) as the result
  const bandView = useMemo((): BandView | null => {
    if (!band || band.key !== storedRes || !result || !ev) return null;
    // a level refined at the weak point and one that is not (box blocked at another voxel size, e.g. the weak point
    // next to a load) are not comparable: then all levels are compared without the refinement
    const mixed = band.levels.some((r) => !!r.data.refine !== !!result.data.refine);
    const plain = (d: typeof result.data) => (mixed && d.refine ? { ...d, refine: undefined } : d);
    const evs = band.levels.map((r) => evaluateScenario(plain(lambda ? scaleResult(r.data, lambda) : r.data), scenario));
    const levels = [
      // the result is already scaled to the current loads
      { voxels: result.voxels, h: result.voxelSize, ev: mixed ? evaluateScenario(plain(result.data), scenario) : ev, main: true },
      ...band.levels.map((r, i) => ({ voxels: r.voxels, h: r.voxelSize, ev: evs[i], main: false })),
    ].sort((a, b) => b.h - a.h);
    const main = levels.findIndex((l) => l.main);
    const done = band.status === 'done' && levels.length >= 3;
    return {
      status: band.status, fraction: 0, levels, plain: mixed,
      // utilisation 1/SF: proportional to the stress, also with the layer criterion
      util: done ? convergenceBand(levels.map((l) => ({ h: l.h, value: 1 / l.ev.safetyFactor })), main) : null,
      disp: done ? convergenceBand(levels.map((l) => ({ h: l.h, value: l.ev.maxDisplacement })), main) : null,
    };
  }, [band, storedRes, result, ev, lambda, material, limits, printed, printVec]);
  const bandShown = useMemo(() => (bandView ? { ...bandView, fraction: bandFraction } : null), [bandView, bandFraction]);

  // after every result: compute the extra levels in the background, one after the other
  useEffect(() => {
    bandWorker.current?.terminate();
    bandWorker.current = null;
    if (!storedRes) { setBand(null); return; }
    const input = storedRes.input ?? buildInput();
    if (!input) return;
    const hs = bandLevels(storedRes.res.voxelSize, storedRes.res.voxels);
    const levels: PublicResult[] = [];
    const key = storedRes;
    setBand({ key, status: 'running', levels: [] });
    setBandFraction(0);
    const next = (i: number) => {
      if (i >= hs.length) { setBand({ key, status: 'done', levels: [...levels] }); setBandFraction(1); bandWorker.current = null; return; }
      bandWorker.current = startWorker(
        { ...input, voxelSize: hs[i], nonlinear: null, buckling: false },
        ({ stage, fraction: f }) => setBandFraction((i + (stage === 'post' ? 1 : stage.startsWith('solve') ? 0.2 + 0.7 * f : 0.1)) / hs.length),
        (res) => { levels.push(res); setBand({ key, status: 'running', levels: [...levels] }); next(i + 1); },
        () => { bandWorker.current = null; setBand({ key, status: 'error', levels: [...levels] }); },
      );
    };
    next(0);
    return () => { bandWorker.current?.terminate(); bandWorker.current = null; };
  }, [storedRes]);

  // exaggeration from the displacement at load factor 1 (non-linear steps keep it, so the shape grows with the load)
  const refDisp = useMemo(
    () => (viewData ? evaluateScenario(viewData, { ...viewScenario, factor: 1 }).maxDisplacement : 0),
    [viewData, view.caseSel, material, limits, printed, printVec],
  );
  const fieldContext: FieldContext | null = ev
    ? {
      E: material.E, nu: material.nu, allowable: ev.allowable, layerAllowable: ev.layerAllowable, printDir: layerVec, compression: compressionRatio(material),
      parts: result?.data.base.parts?.map((p) => ({
        E: p.material.E, nu: p.material.nu, allowable: allowableStress(p.material), printDir: layerVec, compression: compressionRatio(p.material),
        layerAllowable: layerVec && printable(p.material) ? layerAllowable(p.material) : null,
      })),
    }
    : null;
  const lookup = useMemo(() => (result ? nodeLookup(result.data) : null), [result]);
  const size = useMemo(() => (model ? modelSize(model.mesh) : 1), [model]);
  const excluded = useMemo(() => (result && lookup ? displayExcluded(result.data, lookup) : null), [result, lookup]);
  const peeqActive = stepShown && !!nlRes?.plastic;
  const field = modeData ? 'disp' : (view.field === 'layer' && !layerVec) || (view.field === 'peeq' && !peeqActive) ? 'vm'
    : !(advanced ? ADVANCED_FIELDS : BASIC_FIELDS).includes(view.field) ? 'util' : view.field;
  const range = useMemo<[number, number]>(() => {
    if (!viewData || !fieldContext || !evView) return [0, 1];
    if (field === 'vm') return [0, evView.maxStress || 1];
    if (field === 'disp') return [0, evView.maxDisplacement || 1];
    if (field === 'peeq') return [0, Math.max(1e-3, autoRange(viewData, displayCase, field, factors(viewData, { ...viewScenario, caseIndex: displayCase }), fieldContext)[1])];
    return autoRange(viewData, displayCase, field, factors(viewData, { ...viewScenario, caseIndex: displayCase }), fieldContext);
  }, [viewData, evView, field, displayCase, material]);

  // contact with surrounding bodies: suggestions for supports and loads
  const contacts = useMemo(() => {
    if (!model || envBodies.length === 0) return [];
    const size = modelSize(model.mesh);
    const tol = Math.min(0.5, Math.max(0.1, 0.01 * size));
    return envBodies
      .map((b) => {
        const tris = contactTriangles(model.mesh, b.mesh, tol);
        const type: SupportType = tris.length && regionCentroidNormal(model.mesh, tris).flatness < 0.6 ? 'pin' : 'fixed';
        return { body: b, tris, type };
      })
      .filter((c) => c.tris.length > 0);
  }, [model, envBodies]);

  // viewer content: classification preview or the model with its markings
  const allMerged = useMemo(() => (assigning ? mergeMeshes(bodies.map((b) => b.mesh)) : null), [assigning, bodies.length]);
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    if (assigning && allMerged) {
      v.setMesh(allMerged);
      v.setEnvironment(null);
      v.setPrintBed(null);
      v.showFloor(true);
    }
  }, [assigning, allMerged]);
  useEffect(() => {
    const v = viewer.current;
    if (!v || !assigning) return;
    const markings: Marking[] = [];
    let off = 0;
    bodies.forEach((b, i) => {
      const n = b.mesh.indices.length / 3;
      markings.push({ color: b.role === 'test' ? accent : b.role ? ROLE_COLOR[b.role] : BODY_COLORS[i % BODY_COLORS.length], triangles: Array.from({ length: n }, (_, k) => off + k) });
      off += n;
    });
    v.setMarkings(markings, []);
  }, [assigning, bodies, allMerged, accent]);

  useEffect(() => {
    const v = viewer.current;
    if (!v || assigning) return;
    const bed = printed && printAvailable && model && !showResult;
    v.setPrintBed(bed ? norm(printVec) : null, accent);
    if (!bed) v.showFloor(true);
  }, [printed, printAvailable, printVec, model, showResult, assigning, accent]);

  // push markings to the viewer
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model || assigning) return;
    const arrows: ArrowSpec[] = loads.map((ld, i) => {
      const color = LOAD_COLORS[i % LOAD_COLORS.length];
      if (ld.shape !== 'face' && ld.center) {
        return { origin: ld.center, dir: dirVector(model.mesh, ld), color, disc: { radius: ld.radius, normal: seedNormal(model.mesh, ld) } };
      }
      const { c } = regionCentroidNormal(model.mesh, ld.triangles);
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
        ...loads.filter((l) => l.shape === 'face').map((l) => ({ color: LOAD_COLORS[loads.indexOf(l) % LOAD_COLORS.length], triangles: l.triangles })),
        ...(areaSelect && draftTris.length ? [{ color: DRAFT_COLOR, triangles: draftTris }] : []),
      ],
      // in the result, supports and load arrows share one switch
      showResult && !view.showBC ? [] : arrows,
      showResult && !view.showBC ? [] : supports.map((sp) => ({
        ...supportGlyph(model.mesh, sp, size),
        // Essential: a plain-language tag at every support symbol
        ...(advanced ? {} : { label: t(`support.tag.${sp.type}` as Key) }),
      })),
    );
  }, [model, supports, loads, showResult, assigning, size, view.showBC, areaSelect, draftTris, advanced, getLang()]);

  // result display: colours only when the field, the scale or the scenario changes; section, deformation and probes
  // separately (moving the section slider does not recolour the whole surface)
  const [scaleMin, scaleMax] = view.scale ? [view.scale.min, view.scale.max] : range;
  const surface = useMemo(() => {
    if (!showResult || !viewData || !evView || !fieldContext) return null;
    const f = factors(viewData, { ...viewScenario, caseIndex: displayCase });
    const scale = { field, min: scaleMin, max: scaleMax, limits };
    return { f, scale, fc: fieldContext, ...surfaceView(viewData, displayCase, f, fieldContext, scale, excluded ?? undefined) };
  }, [showResult, viewData, evView, displayCase, field, scaleMin, scaleMax, limits, excluded]);
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model || assigning) return;
    if (!surface || !viewData || !evView) {
      v.setResult(null);
      return;
    }
    const d = viewData;
    // with a section the shape is shown undeformed: the cut face belongs to the undeformed part
    const dispScale = deformScale(size, refDisp, (view.deformed || !!modeData) && !view.section, advanced && view.trueScale && !modeData);
    v.setResult({ positions: d.display.positions, indices: d.display.indices, colors: surface.colors, disp: surface.disp, dispScale, weakPoint: stepShown ? nlRes!.failPoint ?? evView.weakPoint : modeData ? result!.data.buckling?.cases[linCase]?.point ?? null : ev!.weakPoint });
  }, [surface, view.deformed, view.trueScale, advanced, !!view.section, size, model, assigning, refDisp]);
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model || assigning || !surface || !viewData) return;
    v.sectionColor = accent;
    if (view.section && lookup) {
      const sec = sectionView(viewData, lookup, view.section.axis, view.section.at, displayCase, surface.f, surface.fc, surface.scale);
      v.setSection({ ...view.section, ...sec });
    } else v.setSection(null);
  }, [surface, view.section, lookup, model, assigning, accent]);
  // dragging the section arrow in the 3D view moves the plane (within the part)
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.onSectionDrag = result ? (at) => setView((cur) => {
      if (!cur.section) return cur;
      const [lo, hi] = axisRange(result.data, cur.section.axis);
      return { ...cur, section: { ...cur.section, at: Math.min(hi, Math.max(lo, at)) } };
    }) : null;
  }, [result]);
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.setHighlight(showResult && showUnmapped && result?.unmapped && !assigning ? result.unmapped.triangles : null);
  }, [showResult, showUnmapped, result, assigning, model]);
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model || assigning) return;
    v.setProbes(surface ? probes.map((p, i) => ({ pos: p.pos, label: String(i + 1) })) : []);
  }, [surface, probes, model, assigning]);

  // brush / lasso selection
  const eps = useMemo(() => (model ? meshEps(model.mesh) : 0), [model]);
  useEffect(() => {
    setSel(emptyHistory());
    setLiveSel(null);
  }, [model]);
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.setSelectMode(areaSelect ? (selMode as 'brush' | 'lasso') : 'off');
    v.brushRadius = brushD / 2;
    v.eraser = eraser;
    v.onBrush = (tri, point, remove, phase) => {
      if (!model) return;
      if (phase === 'end') {
        const done = strokeSet.current;
        strokeSet.current = null;
        setLiveSel(null);
        if (done) setSel((h) => commit(h, done));
        return;
      }
      if (phase === 'start' || !strokeSet.current) strokeSet.current = new Set(selRef.current.present);
      const set = strokeSet.current;
      for (const t of discRegion(model.mesh, model.adj, tri, point, brushD / 2, eps)) {
        if (remove) set.delete(t);
        else set.add(t);
      }
      setLiveSel([...set]);
    };
    v.onLasso = (tris, remove) => {
      if (!model) return;
      setSel((h) => commit(h, combine(h.present, fillHoles(tris, model.adj), remove)));
    };
  }, [areaSelect, selMode, brushD, eraser, model, eps]);

  function applyDraft() {
    const tris = sel.present;
    if (!model || !tris.length) return;
    if (tool === 'face') {
      // no seed: a painted region is kept as drawn when the load kind changes
      setLoads([...loads, {
        id: nextId++, triangles: tris, shape: 'face', radius: 0, kind: 'force', kg: 1, dir: 'down', vec: [0, 0, -1],
        point: null, torqueNm: 1, case: 0, via: 'direct',
      }]);
    } else if (tool === 'fixed' || tool === 'slide') {
      setSupports([...supports, { id: nextId++, type: tool, triangles: tris, axes: ALL_AXES, bed: DEFAULT_BED }]);
    } else return;
    setSel(emptyHistory());
  }

  // keyboard: undo / redo, Enter applies, Esc clears
  useEffect(() => {
    if (!areaSelect) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z' && !e.shiftKey) setSel(undo);
      else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) setSel(redo);
      else if (k === 'enter' && !mod) applyDraft();
      else if (k === 'escape') setSel((h) => commit(h, []));
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // picking
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.pickEnabled = assigning || (!!model && tool !== 'none' && !running && !showResult);
    v.toolCursor = tool === 'none' || assigning ? 'pointer'
      : tool === 'fixed' || tool === 'slide' || tool === 'pin' ? toolCursor(tool, SUPPORT_COLORS[tool])
        : tool === 'keep' ? toolCursor('keep', '#16a34a')
          : tool === 'bed' ? toolCursor('bed', '#0d9488') : toolCursor(tool, '#ea7317');
    v.resultPickEnabled = showResult && advanced && view.probeMode;
    v.onResultPick = (verts, bary, pos) => setProbes((ps) => [...ps, { id: nextId++, verts, bary, pos }]);
    v.onPick = (tri, point) => {
      if (assigning) {
        let off = 0;
        for (const b of bodies) {
          const n = b.mesh.indices.length / 3;
          if (tri < off + n) {
            const order: (Role | null)[] = ['test', 'env', 'remove'];
            const next = order[(order.indexOf(b.role) + 1) % 3];
            setBodies(bodies.map((x) => (x.id === b.id ? { ...x, role: next } : x)));
            return;
          }
          off += n;
        }
        return;
      }
      if (!model) return;
      if (tool === 'keep') {
        // a picked face is kept (green); clicking it again removes it
        const hit = dsetup.keep.faces.findIndex((f) => f.triangles.includes(tri));
        const faces = hit >= 0 ? dsetup.keep.faces.filter((_, i) => i !== hit)
          : [...dsetup.keep.faces, { triangles: floodSelect(model.mesh, model.adj, tri, tolerance), thickness: dsetup.keep.faces.at(-1)?.thickness ?? 1 }];
        setDsetup({ ...dsetup, keep: { ...dsetup.keep, faces } });
        return;
      }
      if (tool === 'bed') {
        const n: Vec3 = [0, 0, 0];
        const { n: rn } = regionCentroidNormal(model.mesh, floodSelect(model.mesh, model.adj, tri, 5));
        triangleNormal(model.mesh, tri, n);
        // the clicked face lies on the bed: the build direction points away from it
        setPrintVec((Math.hypot(...rn) > 0.5 ? [-rn[0], -rn[1], -rn[2]] : [-n[0], -n[1], -n[2]]) as Vec3);
        setPrinted(true);
        setTool('none');
        return;
      }
      // point and circle loads are always added (they may sit on a loaded or supported face); they are removed
      // with their ✕. Clicking a marked face with any other tool removes the mark.
      const spot = tool === 'point' || tool === 'circle';
      const inSup = !spot && supports.find((f) => f.triangles.includes(tri));
      if (inSup) {
        setSupports(supports.filter((f) => f !== inSup));
        return;
      }
      const inLoad = !spot && loads.find((l) => l.triangles.includes(tri) && l.shape === 'face');
      if (inLoad) {
        setLoads(loads.filter((l) => l !== inLoad));
        return;
      }
      if (tool === 'face' || tool === 'point' || tool === 'circle') {
        setPickError(null);
        const radius = tool === 'circle' ? Math.max(0, circleD / 2) : 0;
        const triangles = tool === 'face' ? floodSelect(model.mesh, model.adj, tri, tolerance) : discRegion(model.mesh, model.adj, tri, point, radius);
        setLoads([...loads, {
          id: nextId++, triangles, seed: tri, shape: tool, center: tool === 'face' ? undefined : point, radius,
          // clicked faces push perpendicular onto the surface by default (painted regions keep "down")
          kind: 'force', kg: 1, dir: 'normal', vec: [0, 0, -1], point: null, torqueNm: 1, case: 0, via: 'direct',
        }]);
      } else if (tool !== 'none') {
        let sel: number[];
        if (tool === 'pin') {
          const hole = floodSelectHole(model.mesh, model.adj, tri, Math.max(tolerance, PIN_MIN_TOLERANCE));
          if (!hole.axis) {
            setPickError(t('error.pinNoHole'));
            return;
          }
          sel = hole.triangles;
        } else sel = floodSelect(model.mesh, model.adj, tri, tolerance);
        setPickError(null);
        setSupports([...supports, { id: nextId++, type: tool, triangles: sel, axes: ALL_AXES, bed: DEFAULT_BED }]);
      }
    };
  }, [model, tool, tolerance, circleD, supports, loads, running, showResult, advanced, view.probeMode, assigning, bodies]);

  function resetResultView(res: PublicResult) {
    setView({ ...initialView(), field: view.field === 'layer' ? 'vm' : view.field, caseSel: res.data.base.cases.length > 1 ? 'envelope' : 0 });
    setProbes([]);
  }

  function clearInputs() {
    setSupports([]);
    setLoads([]);
    setCaseNames(['1']);
    setStored(null);
    setScreen('edit');
    setRunError(null);
  }

  /** Build the analysed model from the bodies marked as test object; show the surroundings. */
  function finalize(list: Body[], name = fileName, offerGuide = true) {
    const test = list.filter((b) => b.role === 'test');
    const env = list.filter((b) => b.role === 'env');
    setAssigning(false);
    setBodies(list.filter((b) => b.role !== 'remove'));
    clearInputs();
    if (test.length === 0) {
      setModel(null);
      viewer.current?.setMesh(null);
      viewer.current?.setEnvironment(null);
      return;
    }
    const merged = mergeMeshes(test.map((b) => b.mesh));
    const mesh = refineMesh(merged, modelSize(merged) / MODEL_DETAIL[TIER].div, MODEL_DETAIL[TIER].maxTriangles);
    const m = makeModel(test.length === 1 && list.length > 1 ? test[0].name : name, mesh);
    setModel(m);
    viewer.current?.setMesh(m.mesh);
    viewer.current?.setEnvironment(env.length ? mergeMeshes(env.map((b) => b.mesh)) : null);
    // with the guide open, clicks into the model do nothing until it asks for one (closing it hands back "fixed")
    const guided = offerGuide && app !== 'gd';
    setTool(guided ? 'none' : 'fixed');
    if (guided) setGuide((g) => Math.abs(g) + 1);
  }

  function loadBodies(list: Body[], name: string) {
    setFileName(name);
    setImportError(null);
    if (list.length === 0) throw new Error('empty');
    if (list.length === 1) {
      finalize([{ ...list[0], role: 'test' }], name);
      return;
    }
    clearInputs();
    setModel(null);
    setBodies(list);
    setAssigning(true);
  }

  function removeBody(id: number) {
    const b = bodies.find((x) => x.id === id);
    if (!b) return;
    if (b.role === 'env') {
      const rest = bodies.filter((x) => x.id !== id);
      setBodies(rest);
      const env = rest.filter((x) => x.role === 'env');
      viewer.current?.setEnvironment(env.length ? mergeMeshes(env.map((x) => x.mesh)) : null);
      return;
    }
    finalize(bodies.map((x) => (x.id === id ? { ...x, role: 'remove' as Role } : x)), fileName, false);
  }

  async function openProject(file: File) {
    const p = await decodeProject(new Uint8Array(await file.arrayBuffer()));
    const m = makeModel(p.name, p.mesh);
    pendingSetup.current = p.designSetup ?? defaultDesignSetup();
    pendingStudy.current = p.study ? { variants: p.study.map((v) => ({ ...v })) } : null;
    const sups: Support[] = p.supports.map((x) => ({ id: nextId++, type: x.type, triangles: x.triangles, axes: x.axes ?? ALL_AXES, bed: x.bed && x.bed in BED_PRESETS ? x.bed : 'rigid' }));
    const nTri = p.mesh.indices.length / 3;
    const lds: LoadRegion[] = p.loads.map((l) => ({
      id: nextId++, triangles: l.triangles, kg: l.kg,
      dir: ([...DIRS, 'custom'] as string[]).includes(l.dir) ? (l.dir as DirKey) : 'down',
      kind: (LOAD_KINDS as string[]).includes(l.kind ?? '') ? (l.kind as LoadKind) : 'force',
      shape: l.shape === 'point' || l.shape === 'circle' ? l.shape : 'face', center: l.center, radius: l.radius ?? 0,
      vec: l.vec ?? [0, 0, -1], point: l.point ?? null, torqueNm: l.torqueNm ?? 1, case: l.case ?? 0,
      via: l.via === 'direct' || (l.via && l.via in BED_PRESETS) ? l.via : 'direct',
      seed: typeof l.seed === 'number' && l.seed >= 0 && l.seed < nTri ? l.seed : undefined,
    }));
    const pm = p.material && validMaterial(p.material) ? withCategory(p.material) : null;
    const addMats = [...(pm && !materials.some((x) => x.id === pm.id) ? [pm] : [])];
    if (p.material) setMatId(p.material.id);
    const st = p.settings ?? {};
    const envList: Body[] = (p.env ?? []).map((e) => ({ id: nextId++, name: e.name, mesh: e.mesh, role: 'env' }));
    // bodies with their own material: already inside the merged model mesh, only their material is kept
    const partMats = (p.parts ?? []).filter((x) => x.material && validMaterial(x.material)).map((x) => ({ ...x, material: withCategory(x.material) }));
    const newMats = partMats.map((x) => x.material).filter((pmat, i, arr) => !materials.some((m) => m.id === pmat.id) && arr.findIndex((q) => q.id === pmat.id) === i);
    const partList: Body[] = partMats.map((x) => ({ id: nextId++, name: x.name, mesh: x.mesh, role: 'test', matId: x.material.id, inMain: true }));
    setFileName(p.name);
    setAssigning(false);
    for (const nm of newMats) if (!addMats.some((x) => x.id === nm.id)) addMats.push(nm);
    if (addMats.length) setMaterials([...materials, ...addMats]);
    setBodies([{ id: nextId++, name: p.name, mesh: p.mesh, role: 'test' }, ...partList, ...envList]);
    setModel(m);
    viewer.current?.setMesh(m.mesh);
    viewer.current?.setEnvironment(envList.length ? mergeMeshes(envList.map((b) => b.mesh)) : null);
    setSupports(sups);
    setLoads(lds);
    setCaseNames(st.caseNames?.length ? st.caseNames : ['1']);
    setSelfWeight(p.selfWeight);
    setMode(p.mode);
    if (st.voxelTarget) setVoxelTarget(Math.min(VOXEL_MAX, Math.max(VOXEL_MIN, st.voxelTarget)));
    const pv = st.printVec ?? (typeof st.printDir === 'number' ? ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[])[st.printDir] : null);
    setPrinted(!!pv && st.printed !== false);
    if (pv) setPrintVec(pv);
    setFill(st.fill ?? DEFAULT_FILL);
    const fe = st.fillEnabled ?? legacyFillEnabled(st);
    setFillEnabled(fe);
    setBuckling(st.buckling ?? true);
    setNl({ plastic: !!st.nl?.plastic, geometric: !!st.nl?.geometric, caseIndex: Math.max(0, Math.floor(st.nl?.caseIndex ?? 0)) });
    setRunError(null);
    const res = p.result && READABLE_RESULT_VERSIONS.includes(p.result.data?.version) ? p.result : null;
    if (p.result && !res) setImportError(t('project.oldResult'));
    if (res) {
      const tgt = st.mode === 'custom' || st.advanced ? (st.voxelTarget ?? VOXEL_DEFAULT) : MODE_TARGET[p.mode];
      if (st.advanced !== undefined) setAdvanced(st.advanced);
      const savedMat = pm ?? materials.find((x) => x.id === p.material?.id) ?? material;
      const savedPrint = analysisPrint({ material: savedMat, printed: !!pv && st.printed !== false, fillEnabled: fe, fill: st.fill ?? DEFAULT_FILL });
      const mainMat = savedMat;
      const savedKey = partMats.length
        ? JSON.stringify([mainMat.id, mainMat.E, mainMat.nu, mainMat.density, ...partMats.filter((x) => x.material.id !== mainMat.id).map((x) => [x.name, x.material.id, x.material.E, x.material.nu, x.material.density])])
        : '';
      setStored({ res, model: m, supports: sups, loads: lds, selfWeight: p.selfWeight, target: tgt, print: savedPrint, partsKey: savedKey });
      resetResultView(res);
      setScreen('result');
    } else {
      setStored(null);
      setScreen('edit');
    }
  }

  async function onFile(file: File | undefined, up = yUp) {
    if (!file) return;
    objFile.current = /\.obj$/i.test(file.name) ? file : null;
    setImporting(true);
    setImportError(null);
    try {
      if (isProjectFile(file.name)) await openProject(file);
      else {
        const imp = await importFile(file, { yUp: up });
        loadBodies(bodiesFromParts(imp.parts, file.name), file.name);
      }
    } catch (e) {
      if (e instanceof ProjectError) setImportError(t(e.code === 'version' ? 'project.errorVersion' : 'project.errorFormat'));
      else setImportError(t('import.error', { msg: String((e as Error).message ?? e) }));
    } finally {
      setImporting(false);
    }
  }

  async function saveProject(withResult = true) {
    if (!model) return;
    const p: ProjectData = {
      name: model.name,
      mesh: model.mesh,
      bodies: 1,
      env: envBodies.map((b) => ({ name: b.name, mesh: b.mesh })),
      ...(parts.length ? { parts: parts.map((x) => ({ name: x.name, mesh: x.mesh, material: x.material })) } : {}),
      material,
      limits,
      mode,
      selfWeight,
      supports: supports.map((x) => ({ type: x.type, triangles: x.triangles, axes: x.axes, bed: x.bed })),
      loads: loads.map((l) => ({
        triangles: l.triangles, kg: l.kg, dir: l.dir, kind: l.kind, vec: l.vec, point: l.point ?? undefined, torqueNm: l.torqueNm,
        case: l.case, seed: l.seed, shape: l.shape, center: l.center, radius: l.radius, via: l.via,
      })),
      settings: { advanced, voxelTarget, printed, printVec, fill, fillEnabled, caseNames, nl, buckling },
      designSetup: dsetup,
      result: withResult ? result : null,
    };
    const st = study && study.model === model ? study.variants : null;
    if (!st) { download(await encodeProject(p), baseName(model.name) + PROJECT_EXT); return; }
    const save = (only?: boolean[]) => st.flatMap((v, i): ProjectVariant[] => {
      if (only && !only[i]) return [];
      const { run, stored, ...card } = v;
      let sv = stored;
      if (run) {
        const { surface: _s, rho, passive: _p, threads: _t, ...rest } = run.res;
        sv = { res: { ...rest, rhoQ: quantize(rho) }, volume: run.volume, sfTarget: run.sfTarget };
      }
      return [{ ...card, state: card.state === 'running' ? 'queued' : card.state, ...(sv ? { stored: sv } : {}) }];
    });
    let bytes = await encodeProject({ ...p, study: save() });
    if (bytes.length > STUDY_SAVE_MB * 1e6) {
      const front = paretoFront(st.map((v) => ({ mass: v.state === 'done' ? v.massG ?? Infinity : Infinity, sf: v.state === 'done' ? v.sf ?? null : null })));
      if (front.some((f, i) => !f && st[i].state === 'done') && window.confirm(t('study.bigSave', { mb: fmt(bytes.length / 1e6, 0) }))) {
        bytes = await encodeProject({ ...p, study: save(front) });
      }
    }
    download(bytes, baseName(model.name) + PROJECT_EXT);
  }

  /** key values of the shown result (report and CSV) */
  function resultValues(): ReportValue[] {
    if (!result || !ev) return [];
    const v: ReportValue[] = [
      { label: t('result.maxStress'), value: ev.maxStress, unit: 'MPa' },
      { label: t('result.allowable'), value: ev.allowable, unit: 'MPa', digits: 1 },
    ];
    if (ev.maxLayerStress !== null) v.push({ label: t('layer.stress'), value: ev.maxLayerStress, unit: 'MPa' });
    v.push({ label: t('result.sf'), value: ev.safetyFactor, unit: '' });
    if (ev.holdsKg !== null && Number.isFinite(ev.holdsKg)) v.push({ label: t('compare.holds'), value: unitK === 'N' ? ev.holdsKg * G_N_PER_KG : ev.holdsKg, unit: unitK === 'N' ? 'N' : 'kg', digits: 1 });
    v.push({ label: t('result.disp'), value: ev.maxDisplacement, unit: 'mm', digits: 3 });
    v.push({ label: t('result.mass'), value: ev.massG, unit: 'g', digits: 1 });
    return v;
  }

  function saveResult(kind: SaveKind) {
    if (!model || !result || !ev) return;
    if (kind === 'project' || kind === 'projectLight') { void saveProject(kind === 'project'); return; }
    if (kind === 'image') { saveImage(); return; }
    const desc = describeResult(result, ev, { ...view, field }, advanced, unitK);
    const printText = !layerVec ? t('report.solid')
      : `${t('report.printDir')}: (${layerVec.map((x) => fmt(x, 2)).join(', ')})${print ? ` · ${t('print.walls')} ${fmt(print.wall, 1)} mm, ${t('print.infill')} ${Math.round(print.infill * 100)} %` : ''}`;
    if (kind === 'values') {
      const head: [string, string][] = [[t('report.model'), model.name], [t('report.material'), [matName(material), ...(result.data.base.parts ?? []).map((p) => `${p.name}: ${matName(p.material)}`)].join(' · ')], [t('report.load'), desc.load ?? '']];
      download(new TextEncoder().encode(valuesCsv(resultValues(), head)), `${baseName(model.name)}-values.csv`);
      return;
    }
    const html = reportHtml({
      name: model.name, dims: info?.dims ?? [], material: [matName(material), ...(result.data.base.parts ?? []).map((p) => `${p.name}: ${matName(p.material)}`)].join(' · '), print: printText, load: desc.load,
      rating: ev.rating, title: desc.title, text: desc.text, expected: desc.expected, breakAt: desc.breakAt, rec: desc.rec,
      accuracy: ((n) => (n && n.kind !== 'running' ? n.text : null))(accuracyNote(bandShown, ev, desc.times, advanced)),
      warnings: result.warnings.filter((w) => w !== 'unmapped').map((w) => t(`warn.${w}` as Key)),
      values: resultValues(),
      mesh: t('result.details', { voxels: result.voxels.toLocaleString(), h: fmt(result.voxelSize, 2), time: fmt(result.seconds, 1) }),
      view: t(`field.${field}` as Key), image: viewer.current?.screenshot() ?? '', date: new Date(),
    }, getLang());
    download(new TextEncoder().encode(html), `${baseName(model.name)}-report.html`);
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
    if (!viewData || !fieldContext || !model) return;
    const f = factors(viewData, { ...viewScenario, caseIndex: displayCase });
    const lines = ['nr;x_mm;y_mm;z_mm;von_mises_MPa;s1_MPa;s3_MPa;displacement_mm;layer_MPa;safety_factor'];
    probes.forEach((p, i) => {
      const v = probeValues(viewData, displayCase, p, f, fieldContext);
      lines.push([i + 1, ...p.pos.map((x) => x.toFixed(3)), v.vm.toFixed(4), v.s1.toFixed(4), v.s3.toFixed(4), v.disp.toFixed(5),
        v.layer === null ? '' : v.layer.toFixed(4), Number.isFinite(v.sf) ? v.sf.toFixed(3) : 'inf'].join(';'));
    });
    download(new TextEncoder().encode(lines.join('\n') + '\n'), `${baseName(model.name)}-probes.csv`);
  }

  function rescale(f: number) {
    finalize(bodies.map((b) => ({ ...b, mesh: scaleMesh(b.mesh, f) })), fileName, false);
  }

  function buildInput(tgt?: number, over?: { mesh: TriMesh; supports: Support[]; loads: LoadRegion[]; h?: number; material?: Material }): AnalysisInput | null {
    if (!model) return null;
    const mesh = over?.mesh ?? model.mesh;
    const sups = over?.supports ?? supports;
    const lds = over?.loads ?? loads;
    const used = Math.max(0, ...lds.map((l) => l.case)) + 1;
    return {
      mesh,
      material: over?.material ?? material,
      mode,
      targetVoxels: tgt ?? target,
      // an optimised shape has thin members: it is checked with half the voxel size of its optimisation
      ...(over?.h ? { voxelSize: over.h } : !over && origin && model !== origin.model && tgt === undefined ? { voxelSize: origin.h } : {}),
      supports: sups.map((x) => ({ type: x.type, triangles: x.triangles, axes: x.type === 'fixed' ? x.axes : undefined, bed: BED_PRESETS[advanced ? x.bed : DEFAULT_BED] })),
      loads: lds.map((l): LoadInput => ({
        triangles: l.triangles, kg: l.kg, dir: dirVector(mesh, l), kind: l.shape === 'face' ? l.kind : 'force',
        point: l.kind === 'remote' && l.shape === 'face' ? l.point ?? undefined : undefined, torqueNm: l.torqueNm, case: l.case,
        center: l.shape === 'face' ? undefined : l.center, radius: l.shape === 'face' ? undefined : l.radius,
        // Essential offers no choice of counterpart or load introduction: its defaults apply
        via: advanced ? viaOf(l) : undefined,
      })),
      caseNames: caseNames.slice(0, Math.max(used, 1)),
      selfWeight,
      limits,
      print: over?.material ? analysisPrint({ material: over.material, printed, fillEnabled, fill }) : print,
      ...(parts.length && !over ? { parts } : {}),
      refine,
      display: RESULT_DETAIL[TIER],
      printDir: layerVec,
      buckling,
      nonlinear: nl.plastic || nl.geometric ? { plastic: nl.plastic, geometric: nl.geometric, caseIndex: Math.min(nl.caseIndex, Math.max(used, 1) - 1) } : null,
    };
  }

  function startWorker(
    input: AnalysisInput,
    onProgress: (p: RunState) => void,
    onDone: (r: PublicResult) => void,
    onError: (msg: string) => void,
  ): Worker {
    const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const msg = e.data;
      if (msg.type === 'progress') onProgress({ stage: msg.stage, fraction: msg.fraction, info: msg.info });
      else {
        w.terminate();
        if (msg.type === 'topoDone') return;
        if (msg.type === 'done') {
          // review P7: show whether the solver could use several threads (needs a cross-origin isolated page)
          console.info(`BreakPoint: solver threads ${msg.result.threads ?? 1}, crossOriginIsolated ${globalThis.crossOriginIsolated === true}`);
          onDone(msg.result);
        } else onError(msg.code === 'generic' ? t('error.generic', { msg: msg.message }) : t(`error.${msg.code}` as Key));
      }
    };
    w.onerror = (e) => {
      w.terminate();
      onError(t('error.generic', { msg: e.message }));
    };
    w.postMessage({ type: 'run', input, threads: THREADS } satisfies WorkerIn);
    return w;
  }

  /** the input of a run, or null (with a message) if supports or loads are missing */
  function checkedInput(needLoad: boolean): AnalysisInput | null {
    const input = buildInput();
    if (!input || !model) return null;
    if (supports.length === 0) {
      setRunError(t('run.needFixed'));
      return null;
    }
    const anyLoad = loads.some((l) => (l.kind === 'torque' && l.shape === 'face' ? l.torqueNm !== 0 : l.kg > 0));
    if (!anyLoad && (needLoad || !selfWeight)) {
      setRunError(t('run.needLoad'));
      return null;
    }
    if (loads.some((l) => l.kind === 'remote' && l.shape === 'face' && !l.point)) {
      setRunError(t('load.needPoint'));
      return null;
    }
    setRunError(null);
    return input;
  }

  /** a body for the design set-up: the design space or a keep-free zone */
  async function importDesignBody(file: File | undefined) {
    if (!file) return;
    try {
      const imp = await importFile(file, { yUp });
      const mesh = mergeMeshes(imp.parts.map((x) => fromSoup(x.soup)).filter((m) => m.indices.length > 0));
      if (!mesh.indices.length) return;
      const name = file.name;
      if (gdImportKind.current === 'space') setDsetup((x) => ({ ...x, space: { kind: 'body', name, mesh } }));
      else setDsetup((x) => ({ ...x, avoid: { ...x.avoid, bodies: [...x.avoid.bodies, { name, mesh }] } }));
    } catch (e) {
      setRunError(t('import.error', { msg: String((e as Error).message ?? e) }));
    }
  }

  /** analysis input and options of an optimisation with the set-up ds (the resolution is capped) */
  function topoJob(base: AnalysisInput, ds: DesignSetup) {
    // the optimisation runs 150–300 solves: the resolution is capped (mode B solves twice per iteration)
    const cap = ds.mode === 'light' ? TOPO_LIGHT_MAX_VOXELS : TOPO_MAX_VOXELS;
    const input: AnalysisInput = { ...base, voxelSize: undefined, targetVoxels: Math.min(base.targetVoxels ?? 25_000, cap), nonlinear: null, buckling: false, refine: false };
    // fast mode: fewer design iterations (the projection still sharpens up to the end)
    const topo: TopoOptions = { volume: ds.volume, maxIter: mode === 'fast' ? 150 : 300, setup: ds, mode: ds.mode, sfTarget: ds.sfTarget };
    return { input, topo };
  }

  /** one optimisation in a worker, shown in the running window; rejects with the message 'cancel' when cancelled */
  function topoRun(input: AnalysisInput, topo: TopoOptions): Promise<TopologyResult & { threads?: number }> {
    runInput.current = input;
    runTopo.current = topo;
    setRunning({ stage: 'voxelize', fraction: 0 });
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
      const end = () => {
        w.terminate();
        if (worker.current === w) worker.current = null;
        topoStop.current = null;
      };
      topoStop.current = () => { end(); reject(new Error('cancel')); };
      w.onmessage = (e: MessageEvent<WorkerOut>) => {
        const msg = e.data;
        if (msg.type === 'progress') { setRunning({ stage: msg.stage, fraction: msg.fraction, info: msg.info }); return; }
        end();
        if (msg.type === 'topoDone') resolve(msg.result);
        else if (msg.type === 'error') reject(new Error(msg.code === 'generic' ? t('error.generic', { msg: msg.message }) : t(`error.${msg.code}` as Key)));
      };
      w.onerror = (e) => { end(); reject(new Error(t('error.generic', { msg: e.message }))); };
      w.postMessage({ type: 'topo', input, topo, threads: THREADS } satisfies WorkerIn);
    });
  }

  function stopBackground() {
    checkStop.current?.();
    if (tool === 'keep') setTool('none');
    bandWorker.current?.terminate();
    bandWorker.current = null;
  }

  /** generative design: topology optimisation with the current supports and loads */
  async function optimize(setupOver?: DesignSetup) {
    const checked = checkedInput(true);
    if (!checked || !model) return;
    const ds = setupOver ?? dsetup;
    const { input, topo } = topoJob(checked, ds);
    stopBackground();
    const snap = { model, supportsKey: JSON.stringify(supports), loadsKey: JSON.stringify(loads), volume: ds.volume, mode: ds.mode, sfTarget: ds.sfTarget };
    const bc = { mesh: model.mesh, supports, loads };
    try {
      const res = await topoRun(input, topo);
      setRunning(null);
      runTopo.current = null;
      setDesign({ res, ...snap, check: { state: 'running' } });
      checkDesign(res, bc);
      setShowPart(true);
      setFromStudy(false);
      setScreen('design');
    } catch (e) {
      setRunning(null);
      runTopo.current = null;
      if ((e as Error).message !== 'cancel') setRunError((e as Error).message);
    }
  }

  /** variant study: the queued variants one after the other, each optimised and checked; finished ones stay */
  async function runStudy(resume = false) {
    const checked = checkedInput(true);
    if (!checked || !model) return;
    stopBackground();
    const mats = studyParams.materials.length ? studyParams.materials : [material.id];
    let st = resume && study && study.model === model ? study : {
      model,
      variants: studyVariants({ ...studyParams, mode: dsetup.mode, materials: mats }).map((p): StudyVariant => {
        const m = materials.find((x) => x.id === p.material) ?? material;
        return { params: p, materialName: matName(m), state: 'queued' };
      }),
    };
    const put = (i: number, patch: Partial<StudyVariant>) => {
      st = { ...st, variants: st.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) };
      setStudy(st);
    };
    setStudy(st);
    studyAbort.current = false;
    const bc = { mesh: model.mesh, supports, loads };
    const keys = { model, supportsKey: JSON.stringify(supports), loadsKey: JSON.stringify(loads) };
    const todo = st.variants.map((v, i) => (v.state === 'queued' || v.state === 'running' ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k < todo.length && !studyAbort.current; k++) {
      const i = todo[k], p = st.variants[i].params;
      const mat = materials.find((m) => m.id === p.material) ?? material;
      const ds: DesignSetup = { ...dsetup, mode: p.mode, rMin: p.rMin ?? dsetup.rMin, ...(p.mode === 'stiff' ? { volume: p.value } : { sfTarget: p.value }) };
      const base = buildInput(undefined, { ...bc, material: mat });
      if (!base) break;
      const { input, topo } = topoJob(base, ds);
      put(i, { state: 'running' });
      setStudyNote(t('study.note', { i: k + 1, n: todo.length }));
      let res: TopologyResult;
      try {
        res = await topoRun(input, topo);
      } catch (e) {
        if ((e as Error).message === 'cancel') { put(i, { state: 'queued' }); break; }
        put(i, { state: 'failed' });
        continue;
      }
      setStudyNote(t('study.noteCheck', { i: k + 1, n: todo.length }));
      const sf = await checkRun(res, bc, mat);
      const run: DesignRun = { res, ...keys, volume: ds.volume, mode: ds.mode, sfTarget: ds.sfTarget, check: sf == null ? { state: 'error' } : { state: 'done', sf } };
      put(i, {
        state: 'done', run, thumb: renderThumbnail(res.surface), massG: (res.domainMassG ?? res.massG) * res.volumeSolid,
        stiff: res.compliance > 0 ? res.compliance0 / res.compliance : 0, sf: sf ?? null, iterations: res.iterations, seconds: res.seconds,
      });
    }
    setRunning(null);
    runTopo.current = null;
    setStudyNote(null);
    if (st.variants.some((v) => v.state === 'done')) {
      setStudySel(st.variants.findIndex((v) => v.state === 'done'));
      setShowPart(true);
      setScreen('study');
    }
  }

  /** a study variant read from a project: its shape rebuilt from the stored densities */
  async function rebuildVariant(v: StudyVariant): Promise<DesignRun | null> {
    const sv = v.stored;
    if (!sv || !model) return null;
    const rho = dequantize(sv.res.rhoQ);
    const { grid, elCell, tags } = sv.res;
    let surface = designSurface(grid, elCell, rho, tags);
    let geometry: TopologyResult['geometry'] = 'failed';
    try {
      const M = await loadManifold();
      const keepMask = Float32Array.from(tags, (x) => (x === TAG_KEEP ? 1 : 0));
      const keep = keepMask.some((x) => x > 0) ? voxelSurface(grid, elCell, keepMask, 0.5, 0) : null;
      const ex = exactDesign(M, surface, model.mesh, keep, { shapes: dsetup.avoid.shapes, bodies: dsetup.avoid.bodies.map((b) => b.mesh) }, grid.h);
      surface = ex.surface;
      geometry = ex.status;
    } catch { /* the iso surface stays */ }
    const { rhoQ: _q, ...rest } = sv.res;
    const res: TopologyResult = { ...rest, rho, passive: Uint8Array.from(tags, (x) => (x === TAG_KEEP ? 1 : 0)), surface, geometry };
    return {
      res, model, supportsKey: JSON.stringify(supports), loadsKey: JSON.stringify(loads), volume: sv.volume, mode: v.params.mode,
      sfTarget: sv.sfTarget, check: v.sf == null ? { state: 'error' } : { state: 'done', sf: v.sf },
    };
  }

  /** open a study variant like a single optimisation (export, check) */
  async function openVariant(i: number) {
    const v = study?.variants[i];
    if (!study || !v || v.state !== 'done') return;
    let run = v.run;
    if (!run) {
      run = (await rebuildVariant(v)) ?? undefined;
      if (!run) return;
      const r = run;
      setStudy((s) => (s ? { ...s, variants: s.variants.map((x, j) => (j === i ? { ...x, run: r } : x)) } : s));
    }
    setDesign(run);
    setFromStudy(true);
    setShowPart(true);
    setScreen('design');
  }

  /** the optimised shape as a mesh, with the supports and loads carried over from the part */
  function transferDesign(res: TopologyResult, src: TriMesh, srcSups: Support[], srcLoads: LoadRegion[]) {
    const raw: TriMesh = { positions: Float64Array.from(res.surface.positions), indices: res.surface.indices.slice() };
    const mesh = refineMesh(raw, modelSize(raw) / MODEL_DETAIL[TIER].div, MODEL_DETAIL[TIER].maxTriangles);
    const tol = res.voxelSize;
    let lost = 0;
    const sups = srcSups.flatMap((x) => {
      const tris = transferRegion(src, x.triangles, mesh, tol);
      if (!tris.length) { lost++; return []; }
      return [{ ...x, id: nextId++, triangles: tris }];
    });
    const lds = srcLoads.flatMap((l) => {
      const tris = transferRegion(src, l.triangles, mesh, tol);
      if (!tris.length) { lost++; return []; }
      // seed: the carried-over triangle nearest to the clicked one (its normal sets "perpendicular to the face")
      let seed = tris[0];
      if (l.seed !== undefined) {
        const c = triCentroid(src, l.seed);
        let best = Infinity;
        for (const t of tris) { const d = dist3(triCentroid(mesh, t), c); if (d < best) { best = d; seed = t; } }
      }
      return [{ ...l, id: nextId++, triangles: tris, seed }];
    });
    return { mesh, sups, lds, lost };
  }

  /**
   * Automatic strength check of an optimised shape: the same analysis as "compute the shape" (half the voxel size of
   * the optimisation), in the background. Its safety factor is the real one; the optimisation itself only sees
   * centre stresses on the coarser grid. Resolves null when the check is not possible, undefined when stopped.
   */
  function checkRun(res: TopologyResult, bc: { mesh: TriMesh; supports: Support[]; loads: LoadRegion[] }, mat?: Material): Promise<number | null | undefined> {
    return new Promise((resolve) => {
      let tr: ReturnType<typeof transferDesign>;
      try {
        tr = transferDesign(res, bc.mesh, bc.supports, bc.loads);
      } catch {
        resolve(null);
        return;
      }
      if (tr.lost > 0 || !tr.sups.length || !tr.lds.length) { resolve(null); return; }
      const input = buildInput(undefined, { mesh: tr.mesh, supports: tr.sups, loads: tr.lds, h: res.voxelSize / 2, material: mat });
      if (!input) { resolve(null); return; }
      let w: Worker | null = null;
      const done = (v: number | null | undefined) => {
        if (checkWorker.current === w) checkWorker.current = null;
        checkStop.current = null;
        resolve(v);
      };
      w = startWorker({ ...input, buckling: false, nonlinear: null, refine: false }, () => {}, (r) => done(r.safetyFactor), () => done(null));
      checkWorker.current = w;
      checkStop.current = () => { w?.terminate(); done(undefined); };
    });
  }

  function checkDesign(res: TopologyResult, bc: { mesh: TriMesh; supports: Support[]; loads: LoadRegion[] }) {
    void checkRun(res, bc).then((sf) => {
      if (sf === undefined) return;
      setDesign((d) => (d && d.res === res ? { ...d, check: sf === null ? { state: 'error' } : { state: 'done', sf } } : d));
    });
  }

  /** stage 2: take the optimised shape over as the model, carry supports and loads over and compute it */
  function verifyDesign() {
    if (!design || !model || design.model !== model) return;
    const { mesh, sups, lds, lost } = transferDesign(design.res, model.mesh, supports, loads);
    checkStop.current?.();
    const name = `${baseName(model.name)}-${t('design.fileSuffix')}`;
    setOrigin({ bodies, model, supports, loads, fileName, h: design.res.voxelSize / 2, lost, dsetup });
    const m = makeModel(name, mesh);
    setBodies([{ id: nextId++, name, mesh, role: 'test' }, ...bodies.filter((b) => b.role === 'env')]);
    setModel(m);
    viewer.current?.setMesh(m.mesh);
    setSupports(sups);
    setLoads(lds);
    setTool('none');
    setScreen('edit');
    setApp('check');
    setPendingRun(sups.length > 0 && lds.length > 0);
  }

  /** mode B: the check fell short of the target, run again with a target raised by the shortfall */
  function retargetDesign() {
    if (!design || design.check?.state !== 'done' || !design.check.sf) return;
    const sfNew = Math.min(20, Math.round((design.sfTarget * design.sfTarget) / design.check.sf * 100) / 100);
    const next = { ...dsetup, mode: 'light' as const, sfTarget: sfNew };
    setDsetup(next);
    setScreen('edit');
    optimize(next);
  }

  function restoreOriginal() {
    if (!origin) return;
    // the set-up (picked faces, shapes) belongs to the original model and comes back with it
    pendingSetup.current = origin.dsetup;
    setBodies(origin.bodies);
    setModel(origin.model);
    viewer.current?.setMesh(origin.model.mesh);
    setSupports(origin.supports);
    setLoads(origin.loads);
    setFileName(origin.fileName);
    setOrigin(null);
    setScreen('edit');
  }

  /** bridge back from the check of an optimised shape to the generative design (its result stays) */
  function backToDesign() {
    const run = design && origin && design.model === origin.model;
    restoreOriginal();
    setApp('gd');
    setScreen(run ? 'design' : 'edit');
  }

  /** change the program; the part, supports and loads stay */
  function switchApp(a: AppKind) {
    if (a === app) return;
    setTool('none');
    setScreen('edit');
    setApp(a);
  }

  // the check starts once the new model and its supports / loads are in place
  useEffect(() => {
    if (!pendingRun || !origin || model === origin.model) return;
    setPendingRun(false);
    run();
  }, [pendingRun, model, supports, loads]);

  async function saveDesign3mf() {
    if (!design) return;
    const name = `${baseName(design.model.name)}-${t('design.fileSuffix')}`;
    download(await make3mf(design.res.surface, name), `${name}.3mf`);
  }

  function saveDesignStl() {
    if (!design) return;
    download(binaryStl(design.res.surface), `${baseName(design.model.name)}-${t('design.fileSuffix')}.stl`);
  }

  /** a long run in advanced asks first: estimate, what the finer grid brings, a quicker resolution to use instead */
  const [longRun, setLongRun] = useState<{ est: number; rec: number; recEst: number; stable: boolean } | null>(null);
  const runOpts = { buckling, refine, plastic: nl.plastic, geometric: nl.geometric };
  const [pendingRec, setPendingRec] = useState(false);
  useEffect(() => {
    if (!pendingRec) return;
    setPendingRec(false);
    run();
  }, [pendingRec]);
  function requestRun() {
    if (advanced && model) {
      const speed = stored('printcheck.speed', 1);
      const est = estimateRunSeconds(voxelTarget, runOpts, speed);
      if (est > LONG_RUN_S) {
        // the finest resolution that stays near half a minute (at least the slider minimum)
        let rec = VOXEL_MIN;
        for (let x = 0; x <= 1.0001; x += 0.005) {
          const v = voxelsFromSlider(x);
          if (v < voxelTarget && estimateRunSeconds(v, runOpts, speed) <= LONG_RUN_S / 2) rec = Math.max(rec, v);
        }
        const stable = !!ev && accuracyNote(bandShown, ev, 1, true)?.kind === 'stable';
        setLongRun({ est, rec, recEst: estimateRunSeconds(rec, runOpts, speed), stable });
        return;
      }
    }
    run();
  }

  function run() {
    const input = checkedInput(false);
    if (!input || !model) return;
    const snapshot = { model, supports, loads, selfWeight, target, print: input.print ?? null, input, partsKey };
    // the background levels of the previous result would only slow the new run down
    bandWorker.current?.terminate();
    bandWorker.current = null;
    setBand(null);
    runInput.current = input;
    setRunning({ stage: 'voxelize', fraction: 0 });
    worker.current = startWorker(
      input,
      setRunning,
      (res) => {
        worker.current = null;
        setRunning(null);
        // learn this device's speed for the run-time estimate (smoothed)
        const raw = estimateRunSeconds(res.voxels, runOpts);
        if (raw > 0.5 && res.seconds > 0) {
          const old = stored('printcheck.speed', 1);
          persist('printcheck.speed', Math.min(20, Math.max(0.05, 0.6 * old + 0.4 * (res.seconds / raw))));
        }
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

  /** cancelling asks first: the work done so far is lost */
  const [askCancel, setAskCancel] = useState(false);
  useEffect(() => { if (!running) setAskCancel(false); }, [running]);
  function cancel() {
    setAskCancel(false);
    studyAbort.current = true;
    topoStop.current?.();
    // a study waits for the check of its variant; a single design's check runs on in the background
    if (studyNote) checkStop.current?.();
    worker.current?.terminate();
    worker.current = null;
    runTopo.current = null;
    setRunning(null);
  }

  function resetAdvanced() {
    setLoads(loads.map((l) => ({ ...l, kind: 'force', dir: l.dir === 'custom' ? 'down' : l.dir, case: 0, shape: l.shape === 'circle' ? 'point' : l.shape, radius: l.shape === 'circle' ? 0 : l.radius })));
    setCaseNames(['1']);
    setSupports(supports.map((x) => ({ ...x, axes: ALL_AXES })));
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
  const supportName = (_x: Support, i: number) => t('support.n', { n: i + 1 });
  const forceFactor = unitK === 'N' ? G_N_PER_KG : 1;
  // the result in plain words for the step-by-step guide
  const guideVerdict = useMemo(() => {
    if (guide <= 0 || !result || !ev) return null;
    const d = describeResult(result, ev, { ...view, field }, advanced, unitK);
    return { vkey: d.vkey, title: d.title, text: d.text, governing: ev.governing };
  }, [guide, result, ev, view, field, advanced, unitK]);
  const toolBtn = (tl: Tool, label: string, cls = '', icon?: IconName) => (
    <button class={`tool-btn ${tool === tl ? `active ${cls}` : ''}`} aria-pressed={tool === tl} onClick={() => setTool(tool === tl ? 'none' : tl)}>
      {icon && <Icon name={icon} size={17} />}{label}
    </button>
  );
  const usedTris = (tris: number[]) => {
    const k = tris.join(',');
    return supports.some((x) => x.triangles.join(',') === k) || loads.some((l) => l.triangles.join(',') === k);
  };

  const loadRow = (ld: LoadRegion, i: number) => {
    const color = LOAD_COLORS[i % LOAD_COLORS.length];
    const centroid = () => (model ? regionCentroidNormal(model.mesh, ld.triangles) : { c: [0, 0, 0] as Vec3, n: [0, 0, 1] as Vec3 });
    const faceAdv = advanced && ld.shape === 'face';
    return (
      <div class={`load-card ${advanced ? 'adv' : ''}`} key={ld.id}>
        <div class="load">
          <span class="swatch" style={{ background: color }} />
          <strong class="with-ic"><Icon name={SHAPE_ICON[ld.shape]} size={16} />{t('bc.loadN', { n: i + 1 })}</strong>
          {ld.shape !== 'face' && (
            <span class="muted small">{ld.shape === 'point' ? t('load.shapePoint') : t('load.circleD', { d: fmt(ld.radius * 2, 1) })}</span>
          )}
          {faceAdv && (
            <select class="kind" value={ld.kind} aria-label={t('load.kind')}
              onChange={(e) => {
                const kind = (e.target as HTMLSelectElement).value as LoadKind;
                const patch: Partial<LoadRegion> = { kind };
                // bearing load and torque act on the whole wall of a hole / shaft, the others on the clicked face
                if (model && ld.seed !== undefined) {
                  const wall = kind === 'bearing' || kind === 'torque';
                  const wasWall = ld.kind === 'bearing' || ld.kind === 'torque';
                  if (wall !== wasWall) {
                    const hole = wall ? floodSelectHole(model.mesh, model.adj, ld.seed, Math.max(tolerance, PIN_MIN_TOLERANCE)) : null;
                    if (hole && !hole.axis && kind === 'bearing') {
                      // a bearing load needs a hole; a torque on a flat face (about its normal) stays allowed
                      setPickError(t('error.pinNoHole'), 'load');
                      return;
                    }
                    patch.triangles = hole?.axis ? hole.triangles : floodSelect(model.mesh, model.adj, ld.seed, tolerance);
                  }
                  setPickError(null);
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
          <button class="icon" title={t('bc.remove')} onClick={() => setLoads(loads.filter((l) => l.id !== ld.id))}><Icon name="close" size={15} /></button>
        </div>
        <div class="load">
          {ld.kind === 'torque' && ld.shape === 'face' ? (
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
        {faceAdv && ld.kind === 'remote' && (
          <VecInput label={t('load.point')} value={ld.point ?? [0, 0, 0]} unit="mm" onChange={(point) => updLoad(ld.id, { point })}
            help={t('load.remoteHelp')} />
        )}
        {faceAdv && ld.kind === 'bearing' && <p class="muted small">{t('load.bearingHelp')}</p>}
        {advanced && (ld.shape !== 'face' || ld.kind === 'force') && ld.shape !== 'point' && (
          <div class="load">
            <span class="muted">{t('load.via')}</span>
            <select value={ld.via} aria-label={t('load.via')} onChange={(e) => updLoad(ld.id, { via: (e.target as HTMLSelectElement).value as LoadRegion['via'] })}>
              <option value="direct">{t('load.viaDirect')}</option>
              {(Object.keys(BED_PRESETS) as BedKey[]).filter((k) => k !== 'rubber').map((k) => <option value={k}>{t(`load.via.${k}` as Key)}</option>)}
            </select>
            <Info text={help('load.viaHelp', !advanced)} />
          </div>
        )}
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

  const selectBar = (section: 'support' | 'load') => {
    const show = !!model && (section === 'support' ? tool === 'fixed' || tool === 'slide' : tool === 'face');
    if (!show) return null;
    const n = draftTris.length;
    return (
      <div class="select-bar">
        <div class="row">
          <div class="seg sel-modes" role="group" aria-label={t('sel.mode')}>
            {(['click', 'brush', 'lasso'] as SelectMode[]).map((m) => (
              <button class={selMode === m ? 'on' : ''} aria-pressed={selMode === m} onClick={() => setSelMode(m)}>
                <Icon name={m === 'click' ? 'pick' : m} size={15} />{t(`sel.${m}` as Key)}
              </button>
            ))}
          </div>
          <Info text={help('sel.help', !advanced)} align="right" />
        </div>
        {selMode !== 'click' && (
          <>
            <div class="row sel-opts">
              {selMode === 'brush' && (
                <label class="num">{t('sel.diameter')}
                  <input type="number" min={0.5} step={1} value={brushD}
                    onInput={(e) => { const v = parseFloat((e.target as HTMLInputElement).value); if (v > 0) setBrushD(v); }} /> mm
                </label>
              )}
              <button class={`small ${eraser ? 'on' : ''}`} aria-pressed={eraser} onClick={() => setEraser(!eraser)}>
                <Icon name="eraser" size={15} />{t('sel.erase')}
              </button>
            </div>
            <div class="row sel-actions">
              <span class="muted small sel-count">{n ? t('sel.count', { n }) : t(selMode === 'brush' ? 'sel.hintBrush' : 'sel.hintLasso')}</span>
              <button class="icon" title={t('sel.undo')} aria-label={t('sel.undo')} disabled={!sel.past.length} onClick={() => setSel(undo)}><Icon name="undo" size={16} /></button>
              <button class="icon" title={t('sel.redo')} aria-label={t('sel.redo')} disabled={!sel.future.length} onClick={() => setSel(redo)}><Icon name="redo" size={16} /></button>
              <button class="icon" title={t('sel.clear')} aria-label={t('sel.clear')} disabled={!n} onClick={() => setSel((h) => commit(h, []))}><Icon name="close" size={16} /></button>
            </div>
            <button class="primary small sel-apply" disabled={!n} onClick={applyDraft}>
              {section === 'load' ? t('sel.applyLoad') : t('sel.applySupport', { type: t(`support.${tool}` as Key) })}
            </button>
          </>
        )}
      </div>
    );
  };

  const toleranceSlider = advanced && (
    <label class="slider">
      {t('bc.tolerance', { deg: tolerance })} <Info text={help('bc.toleranceHelp', !advanced)} />
      <input type="range" min={1} max={60} value={tolerance} onInput={(e) => setTolerance(+(e.target as HTMLInputElement).value)} />
    </label>
  );

  const assignPanel = (
    <section class="assign">
      <h2>{t('bodies.title')}</h2>
      <p class="muted">{t('bodies.help')}</p>
      <div class="body-list">
        {bodies.map((b, i) => (
          <div class={`body-row ${b.role ?? 'open'}`} key={b.id}>
            <span class="swatch" style={{ background: b.role === 'test' ? accent : b.role ? ROLE_COLOR[b.role] : BODY_COLORS[i % BODY_COLORS.length] }} />
            <span class="body-name" title={b.name}>{b.name}</span>
            <div class="seg roles" role="group" aria-label={b.name}>
              {(['test', 'env', 'remove'] as Role[]).map((r) => (
                <button class={b.role === r ? 'on' : ''} aria-pressed={b.role === r}
                  onClick={() => setBodies(bodies.map((x) => (x.id === b.id ? { ...x, role: r } : x)))}>
                  {t(`bodies.${r}` as Key)}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {bodies.some((b) => !b.role) && <p class="muted small">{t('bodies.open', { n: bodies.filter((b) => !b.role).length })}</p>}
      <div class="row end">
        <button class="link" onClick={() => { setAssigning(false); setBodies([]); viewer.current?.setMesh(null); }}>{t('bodies.cancel')}</button>
        <button class="primary" disabled={bodies.some((b) => !b.role) || !bodies.some((b) => b.role === 'test')} onClick={() => finalize(bodies)}>
          {t('bodies.apply')}
        </button>
      </div>
    </section>
  );

  // the section whose tool is active is marked, the others step back
  const activeSec = tool === 'none' ? null : tool === 'fixed' || tool === 'slide' || tool === 'pin' ? 'supports'
    : tool === 'bed' ? 'material' : tool === 'keep' ? 'design' : 'loads';
  // design set-up props shared by the zones (step 5) and the further settings (step 6) of the generative design
  const setupProps = {
    setup: dsetup, onChange: setDsetup, bbox: model ? meshBBox(model.mesh) : null, caseNames,
    keepTool: tool === 'keep', onKeepTool: (on: boolean) => setTool(on ? 'keep' : 'none'),
    selected: shapeSel, onSelect: setShapeSel, gizmo, onGizmo: setGizmo,
    onImport: (k: 'space' | 'avoid') => {
      // a file dialog of its own (a second permanent file input would be ambiguous for the model import)
      gdImportKind.current = k;
      const el = document.createElement('input');
      el.type = 'file';
      el.accept = '.stl,.step,.stp,.obj,.3mf';
      el.onchange = () => void importDesignBody(el.files?.[0]);
      el.click();
    },
    disabled: !model || !!running,
  };
  // the steps both programs share: model, material, supports, loads
  const modelSec = (
    <>
      <section>
        <h2><StepIcon name="model" n={1} />{t('step.import')}</h2>
        {origin && model && model !== origin.model && (
          <div class="design-origin">
            <p>{t('design.isDesign', { name: origin.model.name })}</p>
            <p class="muted small">{t('design.isDesignNote', { h: fmt(origin.h, 2) })}</p>
            {origin.lost > 0 && <p class="warn">{t('design.lost', { n: origin.lost })}</p>}
            <div class="row">
              <button class="small with-ic" data-back-gd onClick={backToDesign}><Icon name="back" size={14} />{t('app.backToGd')}</button>
              <button class="link small" onClick={restoreOriginal}>{t('design.backToOriginal')}</button>
            </div>
          </div>
        )}
        {!model ? (
          <>
            <div
              class={`drop ${dragOver ? 'over' : ''}`}
              onClick={() => fileInput.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDropFile}
            >
              <div>{importing ? t('import.loading') : t('import.drop')}</div>
              <small>{t('import.formats')}</small>
            </div>
            <button class="link" onClick={() => loadBodies(bodiesFromParts([{ name: 'bracket.stl', soup: exampleBracket() }], 'bracket.stl'), 'bracket.stl')}>
              {t('import.example')}
            </button>
          </>
        ) : (
          <>
            <ul class="objects">
              {bodies.map((b) => (
                <li key={b.id}>
                  <span class={`role-tag ${b.role}`}>{t(`bodies.${b.role ?? 'test'}` as Key)}</span>
                  <span class="body-name" title={b.name}>{b.role === 'test' && testCount === 1 ? model.name : b.name}</span>
                  {!b.inMain && <button class="icon" title={t('bodies.delete')} aria-label={t('bodies.delete')} onClick={() => removeBody(b.id)}><Icon name="close" size={15} /></button>}
                  {b.role === 'test' && testCount > 1 && (b.inMain || !bodies.some((x) => x.inMain)) && (
                    <label class="body-mat">
                      <span class="muted small">{t('bodies.material')}</span>
                      <select value={b.matId && b.matId !== material.id ? b.matId : ''} aria-label={t('bodies.material')}
                        onChange={(e) => {
                          const v = (e.target as HTMLSelectElement).value;
                          setBodies(bodies.map((x) => (x.id === b.id ? { ...x, matId: v || undefined } : x)));
                        }}>
                        <option value="">{t('bodies.mainMaterial', { name: matName(material) })}</option>
                        {materialGroups(materials).map((g) => (
                          <optgroup label={t(g.label)}>
                            {g.items.map((m) => <option value={m.id}>{matName(m)}</option>)}
                          </optgroup>
                        ))}
                      </select>
                      <Info text={help('bodies.materialHelp', !advanced)} align="right" />
                    </label>
                  )}
                </li>
              ))}
            </ul>
            {info && (
              <p class="muted small">
                {t('import.size', { x: fmt(info.dims[0], 1), y: fmt(info.dims[1], 1), z: fmt(info.dims[2], 1), vol: fmt(info.vol / 1000, 1) })}
              </p>
            )}
            <div class="row between">
              {bodies.length > 1 && !bodies.some((x) => x.inMain) && <button class="link" onClick={() => { setBodies(bodies); setAssigning(true); setModel(null); clearInputs(); }}>{t('bodies.reassign')}</button>}
              <button class="link with-ic" onClick={() => saveProject()}><Icon name="save" size={16} />{t('project.save')}</button>
            </div>
            {objFile.current && (
              <label class="check">
                <input type="checkbox" checked={yUp} disabled={importing}
                  onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setYUp(v); onFile(objFile.current ?? undefined, v); }} />
                {t('import.yUp')}
                <Info text={help('import.yUpHelp', !advanced)} />
              </label>
            )}
            {model.boundaryEdges > 0 && <p class="warn">{t('warn.open', { n: model.boundaryEdges })}</p>}
            {info?.hint && (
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
          </>
        )}
        <input ref={fileInput} type="file" accept={`.stl,.step,.stp,.obj,.3mf,${PROJECT_EXT},.printcheck`} hidden
          onChange={(e) => { const el = e.target as HTMLInputElement; onFile(el.files?.[0]); el.value = ''; }} />
        {importError && <p class="error">{importError}</p>}
      </section>
    </>
  );
  const materialSec = (
    <>
      <section class={`${model ? '' : 'disabled'} ${activeSec === 'material' ? 'sec-on' : ''}`}>
        <h2><StepIcon name="material" n={2} />{t('step.material')}</h2>
        <button class="mat-pick" onClick={() => setShowTable(true)} aria-haspopup="dialog">
          <span class="mat-pick-name">{matName(material)}</span>
          <span class="mat-pick-cat">{t(materialGroups([material])[0].label)}</span>
          <Icon name="chevron" size={16} />
        </button>
        {parts.length > 0 && <p class="muted small">{t('parts.recompute')}</p>}
        {printAvailable && <button class={`print-toggle ${printed ? 'on' : ''}`} aria-pressed={printed} onClick={() => setPrinted(!printed)}>
          <span class="box">{printed && <Icon name="check" size={13} />}</span><Icon name="printer" size={18} />{t('print.toggle')}
        </button>}
        {printAvailable && printed && (
          <div class="print-box">
            <p class="muted">{t('print.how')}</p>
            <div class="orient">
              {([[[0, 0, 1], 'print.asFile', 'bedUp'], [[1, 0, 0], 'print.sideX', 'bedSideX'], [[0, 1, 0], 'print.sideY', 'bedSideY']] as [Vec3, Key, IconName][]).map(([v, k, ic]) => {
                const on = tool !== 'bed' && Math.abs(norm(printVec)[0] * v[0] + norm(printVec)[1] * v[1] + norm(printVec)[2] * v[2]) > 0.999;
                return (
                  <button class={on ? 'on' : ''} aria-pressed={on} onClick={() => setPrintVec(v)}>
                    <Icon name={ic} size={22} class="ic" />{t(k)}
                  </button>
                );
              })}
              <button class={tool === 'bed' ? 'on' : ''} aria-pressed={tool === 'bed'} onClick={() => setTool(tool === 'bed' ? 'none' : 'bed')}>
                <Icon name="pick" size={22} class="ic" />{t('print.pickFace')}
              </button>
            </div>
            <p class="muted small">{tool === 'bed' ? t('print.pickHint') : t('print.bedHint')}</p>
            {isFdm(material) && <label class="check fill-toggle">
              <input type="checkbox" checked={fillEnabled} onChange={(e) => {
                const on = (e.target as HTMLInputElement).checked;
                if (on && presetOf(fill) === 'solid') setFill(PRINT_PRESETS.standard);
                setFillEnabled(on);
              }} />
              {t('print.fillEnable')}
              <span class="exp-badge">{t('print.experimental')}</span>
              <Info text={help('print.fillExperimental', !advanced)} align="right" />
            </label>}
            {isFdm(material) && fillEnabled && <div class="row fill-row">
              <label>{t('print.fill')}</label>
              {advanced ? (
                <>
                  <label class="num">{t('print.walls')}
                    <input type="number" min={0.2} max={10} step={0.1} value={fill.wall}
                      onChange={(e) => { const v = parseFloat((e.target as HTMLInputElement).value); if (v > 0) setFill({ ...fill, wall: v }); }} /> mm
                  </label>
                  <label class="num">{t('print.infill')}
                    <input type="number" min={0} max={100} step={5} value={Math.round(fill.infill * 100)}
                      onChange={(e) => { const v = parseFloat((e.target as HTMLInputElement).value); if (v >= 0 && v <= 100) setFill({ ...fill, infill: v / 100 }); }} /> %
                  </label>
                </>
              ) : (
                <select value={presetOf(fill)} onChange={(e) => setFill(PRINT_PRESETS[(e.target as HTMLSelectElement).value as PrintPreset])}>
                  {(Object.keys(PRINT_PRESETS) as PrintPreset[]).map((k) => <option value={k}>{t(`print.preset.${k}` as Key)}</option>)}
                  {presetOf(fill) === 'custom' && <option value="custom">{t('print.preset.custom', { wall: fill.wall, infill: Math.round(fill.infill * 100) })}</option>}
                </select>
              )}
              <Info text={help('print.fillHelp', !advanced)} align="right" />
            </div>}
          </div>
        )}
      </section>
    </>
  );
  const supportsSec = (
    <>
      <section class={`${model ? '' : 'disabled'} ${activeSec === 'supports' ? 'sec-on' : ''}`}>
        <h2><StepIcon name="supports" n={3} />{t('step.supports')}</h2>
        <p class="muted">{t('support.intro')}</p>
        <div class="tools">
          {SUPPORT_TYPES.map((ty) => toolBtn(ty, t(`support.${ty}` as Key), `sup-${ty}`, SUPPORT_ICON[ty]))}
          <Info text={help('support.help', !advanced)} align="right" />
        </div>
        {selectBar('support')}
        {selMode === 'click' || !areaTool ? toleranceSlider : null}
        {pickError?.at === 'support' && <p class="error" role="alert">{pickError.msg}</p>}
        {contacts.filter((c) => !usedTris(c.tris)).map((c) => (
          <div class="suggest" key={c.body.id}>
            <span class="with-ic"><Icon name="link" size={15} />{t('contact.touches', { name: c.body.name })}</span>
            <button class="small" onClick={() => setSupports([...supports, { id: nextId++, type: c.type, triangles: c.tris, axes: ALL_AXES, bed: DEFAULT_BED }])}>
              <Icon name={SUPPORT_ICON[c.type]} size={15} />{t('contact.asSupport')}
            </button>
          </div>
        ))}
        {supports.map((x, i) => (
          <div class="load support" key={x.id}>
            <span class="swatch" style={{ background: SUPPORT_COLORS[x.type] }} />
            <strong>{t('support.n', { n: i + 1 })}</strong>
            <select value={x.type} aria-label={t('support.type')}
              onChange={(e) => {
                const type = (e.target as HTMLSelectElement).value as SupportType;
                setSupports(supports.map((y) => (y.id === x.id ? { ...y, type } : y)));
              }}>
              {SUPPORT_TYPES.map((ty) => <option value={ty}>{t(`support.${ty}` as Key)}</option>)}
            </select>
            {advanced && x.type === 'fixed' && (
              <span class="axes">
                {[0, 1, 2].map((a) => (
                  <button class={`axis axis-${'xyz'[a]} ${x.axes[a] ? 'on' : ''}`} aria-pressed={x.axes[a]}
                    title={t(`support.axisTip.${'xyz'[a]}` as Key)}
                    onMouseEnter={() => model && viewer.current?.setAxisHint({ origin: regionCentroidNormal(model.mesh, x.triangles).c, axis: a as 0 | 1 | 2 })}
                    onFocus={() => model && viewer.current?.setAxisHint({ origin: regionCentroidNormal(model.mesh, x.triangles).c, axis: a as 0 | 1 | 2 })}
                    onMouseLeave={() => viewer.current?.setAxisHint(null)} onBlur={() => viewer.current?.setAxisHint(null)}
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
            {advanced && <select class="bed" value={x.bed} aria-label={t('support.bed')} title={t('support.bed')}
              onChange={(e) => {
                const bed = (e.target as HTMLSelectElement).value as BedKey;
                setSupports(supports.map((y) => (y.id === x.id ? { ...y, bed } : y)));
              }}>
              {(Object.keys(BED_PRESETS) as BedKey[]).map((k) => <option value={k}>{t(`support.bed.${k}` as Key)}</option>)}
            </select>}
            <button class="icon" title={t('bc.remove')} onClick={() => setSupports(supports.filter((y) => y.id !== x.id))}><Icon name="close" size={15} /></button>
          </div>
        ))}
        {supports.length > 0 && <p class="muted small">{t('support.bedNote')} <Info text={help('support.bedHelp', !advanced)} /></p>}
        {advanced && supports.some((x) => x.type === 'fixed') && <p class="muted small">{t('support.axesHelp')}</p>}
      </section>
    </>
  );
  const loadsSec = (
    <>
      <section class={`${model ? '' : 'disabled'} ${activeSec === 'loads' ? 'sec-on' : ''}`}>
        <h2><StepIcon name="loads" n={4} />{t('step.loads')}</h2>
        <p class="muted">{t('load.intro')}</p>
        <div class="tools">
          {toolBtn('face', t('load.toolFace'), 'load', 'face')}
          {toolBtn('point', t('load.toolPoint'), 'load', 'point')}
          {advanced && toolBtn('circle', t('load.toolCircle'), 'load', 'circle')}
          <Info text={advanced ? t('load.toolHelpAdv') : t('load.toolHelp')} align="right" />
        </div>
        {advanced && tool === 'circle' && (
          <label class="load">
            {t('load.diameter')}
            <input type="number" min={0.1} step={1} value={circleD} onInput={(e) => setCircleD(Math.max(0.1, +(e.target as HTMLInputElement).value || 0))} />
            mm
          </label>
        )}
        {selectBar('load')}
        {selMode === 'click' || !areaTool ? toleranceSlider : null}
        {pickError?.at === 'load' && <p class="error" role="alert">{pickError.msg}</p>}
        {contacts.filter((c) => !usedTris(c.tris)).map((c) => (
          <div class="suggest" key={c.body.id}>
            <span class="with-ic"><Icon name="link" size={15} />{t('contact.touches', { name: c.body.name })}</span>
            <button class="small" onClick={() => setLoads([...loads, {
              id: nextId++, triangles: c.tris, seed: c.tris[0], shape: 'face', radius: 0, kind: 'force', kg: 1, dir: 'normal',
              vec: [0, 0, -1], point: null, torqueNm: 1, case: 0, via: 'plastic',
            }])}><Icon name="loads" size={15} />{t('contact.asLoad')}</button>
          </div>
        ))}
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
      </section>
    </>
  );
  const advChipEl = (
    <>      {!advanced && nAdvanced > 0 && (
        <div class="adv-chip">
          {t('adv.active', { n: nAdvanced })}
          <button class="link" onClick={() => setAdvanced(true)}>{t('adv.show')}</button>
          <button class="link" onClick={resetAdvanced}>{t('adv.reset')}</button>
        </div>
      )}
    </>
  );
  /** "Festigkeit prüfen": steps 1–5 and the way into the generative design */
  const checkPanel = (
    <>
      {result && !running && (
        <button class="secondary top" onClick={() => setScreen('result')}>{t('result.open')}<Icon name="forward" size={16} /></button>
      )}
      {advChipEl}{modelSec}{materialSec}{supportsSec}{loadsSec}
      <section class={model ? '' : 'disabled'}>
        <h2><StepIcon name="run" n={5} />{t('step.run')}</h2>
        {advanced ? (
          <div class="res-slider">
            <div class="res-value">{t('run.voxels', { n: (voxelTarget / 1000).toLocaleString(lang) + 'k' })}</div>
            <input type="range" min={0} max={1} step={0.005} value={sliderFromVoxels(voxelTarget)} aria-label={t('run.resolution')}
              onInput={(e) => setVoxelTarget(voxelsFromSlider(+(e.target as HTMLInputElement).value))} />
            <div class="res-ends"><span>{t('run.fastest')}</span><span>{t('run.most')}</span></div>
            <label class="check">
              <input type="checkbox" checked={refine} onChange={(e) => setRefine((e.target as HTMLInputElement).checked)} />
              {t('run.refine')} <Info text={t('details.refineHelp')} />
            </label>
          </div>
        ) : (
          <div class="modes">
            {(['fast', 'accurate'] as Mode[]).map((m) => (
              <label class={mode === m ? 'active' : ''}>
                <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
                <strong>{t(`run.${m}` as Key)}</strong>
                <small>{t(`run.${m}Help` as Key)}</small>
              </label>
            ))}
          </div>
        )}
        <div class="nl-opts">
          {advanced && (
            <label class="check">
              <input type="checkbox" checked={buckling} onChange={(e) => setBuckling((e.target as HTMLInputElement).checked)} />
              {t('run.buckling')} <Info text={t('run.bucklingHelp')} />
            </label>
          )}
          {advanced ? (
            <>
              <div class="nl-head">{t('run.nl')} <Info text={help('run.nlHelp', false)} /></div>
              <label class="check">
                <input type="checkbox" checked={nl.plastic} onChange={(e) => setNl({ ...nl, plastic: (e.target as HTMLInputElement).checked })} />
                {t('run.nlPlastic')}
              </label>
              <label class="check">
                <input type="checkbox" checked={nl.geometric} onChange={(e) => setNl({ ...nl, geometric: (e.target as HTMLInputElement).checked })} />
                {t('run.nlGeometric')}
              </label>
              {(nl.plastic || nl.geometric) && caseNames.length > 1 && (
                <label class="row small">{t('run.nlCase')}
                  <select value={Math.min(nl.caseIndex, caseNames.length - 1)} onChange={(e) => setNl({ ...nl, caseIndex: +(e.target as HTMLSelectElement).value })}>
                    {caseNames.map((n, i) => <option value={i}>{t('cases.short', { n })}</option>)}
                  </select>
                </label>
              )}
            </>
          ) : (
            <label class="check">
              <input type="checkbox" checked={nl.plastic || nl.geometric}
                onChange={(e) => { const on = (e.target as HTMLInputElement).checked; setNl({ ...nl, plastic: on, geometric: on }); }} />
              {t('run.nlSimple')} <Info text={help('run.nlHelp', true)} />
            </label>
          )}
          {(nl.plastic || nl.geometric) && <small class="muted">{t('run.nlSlow')}</small>}
        </div>
        {running ? (
          <div class="progress">
            <div>{t(`stage.${running.stage}` as Key)}</div>
            <div class="bar"><div style={{ width: `${Math.round(running.fraction * 100)}%` }} /></div>
            <button onClick={() => setAskCancel(true)}>{t('run.cancel')}</button>
          </div>
        ) : (
          <button class="primary" disabled={!model} onClick={requestRun}>{storedRes ? t('run.again') : t('run.start')}</button>
        )}
        {runError && <p class="error">{runError}</p>}
      </section>
      <div class="app-bridge">
        <span>{t('app.bridgeToGd')}</span>
        <button class="link with-ic" data-to-gd disabled={!model || !!running} onClick={() => switchApp('gd')}>{t('app.toGd')}<Icon name="forward" size={14} /></button>
      </div>
    </>
  );
  /** "Generatives Design": the same steps 1–4, then the zones and the goal */
  const gdPanel = (
    <>
      {!running && model && ((design && design.model === model) || (study && study.model === model)) && (
        <div class="row gd-open">
          {design && design.model === model && (
            <button class="secondary top" onClick={() => setScreen('design')}>{t('design.open')}<Icon name="forward" size={16} /></button>
          )}
          {study && study.model === model && (
            <button class="secondary top" data-study-open onClick={() => { setStudySel((i) => (i >= 0 ? i : study.variants.findIndex((v) => v.state === 'done' && !!v.run))); setScreen('study'); }}>
              {t('study.open')}<Icon name="forward" size={16} />
            </button>
          )}
        </div>
      )}
      {advChipEl}{modelSec}{materialSec}{supportsSec}{loadsSec}
      <section class={`gd-zones ${model ? '' : 'disabled'} ${activeSec === 'design' ? 'sec-on' : ''}`}>
        <h2><StepIcon name="zones" n={5} />{t(advanced ? 'gd.stepSpace' : 'gd.stepZones')} <Info text={t('gd.setupHelp')} /></h2>
        <DesignSetupPanel part="zones" advanced={advanced} {...setupProps} />
      </section>
      <section class={`gd-goal ${model ? '' : 'disabled'}`}>
        <h2><StepIcon name="goal" n={6} />{t('gd.stepGoal')} <Info text={t('design.help')} /></h2>
        <div class="seg gd-mode" role="group" aria-label={t('design.goal')}>
          {(['stiff', 'light'] as const).map((m) => (
            <button key={m} class={dsetup.mode === m ? 'on' : ''} aria-pressed={dsetup.mode === m} data-gd-mode={m} disabled={!!running}
              onClick={() => setDsetup((x) => ({ ...x, mode: m }))}>{t(`design.goal.${m}`)}</button>
          ))}
        </div>
        <small class="muted">{t(`design.goalHelp.${dsetup.mode}`)}</small>
        {studyOn && advanced ? (
          <StudySetup params={{ ...studyParams, materials: studyParams.materials.length ? studyParams.materials : [material.id] }}
            onChange={setStudyParams} materials={materials.map((m) => ({ id: m.id, name: matName(m) }))} disabled={!model || !!running} />
        ) : dsetup.mode === 'stiff' ? (
          <div class="res-slider">
            <div class="res-value">{t('design.keep', { p: fmt(topoVol * 100, 0) })}</div>
            <input type="range" min={0.1} max={0.9} step={0.05} value={topoVol} aria-label={t('design.keepLabel')}
              onInput={(e) => setTopoVol(+(e.target as HTMLInputElement).value)} />
            <div class="res-ends"><span>{t('design.light')}</span><span>{t('design.stiff')}</span></div>
          </div>
        ) : (
          <div class="gd-group gd-sf">
            <span class="gd-label">{t('design.sfTarget')} <Info text={t('design.sfTargetHelp')} /></span>
            <div class="seg" role="group" aria-label={t('design.sfTarget')}>
              {[...new Set([1.5, 2, 3, dsetup.sfTarget])].sort((a, b) => a - b).map((v) => (
                <button key={v} class={dsetup.sfTarget === v ? 'on' : ''} aria-pressed={dsetup.sfTarget === v} data-gd-sf={v} disabled={!!running}
                  onClick={() => setDsetup((x) => ({ ...x, sfTarget: v }))}>{fmt(v, v % 1 ? (v * 10) % 1 ? 2 : 1 : 0)}</button>
              ))}
            </div>
          </div>
        )}
        {advanced && (
          <label class="check study-toggle">
            <input type="checkbox" checked={studyOn} data-study-toggle disabled={!model || !!running} onChange={(e) => setStudyOn((e.target as HTMLInputElement).checked)} />
            {t('study.toggle')} <Info text={t('study.toggleHelp')} />
          </label>
        )}
        {advanced && (
          <details class="gd-more">
            <summary>{t('gd.more')}</summary>
            <div class="res-slider gd-res">
              <div class="res-value">{t('run.voxels', { n: (Math.min(voxelTarget, dsetup.mode === 'light' ? TOPO_LIGHT_MAX_VOXELS : TOPO_MAX_VOXELS) / 1000).toLocaleString(lang) + 'k' })}</div>
              <input type="range" min={0} max={1} step={0.005} value={sliderFromVoxels(voxelTarget)} aria-label={t('run.resolution')}
                onInput={(e) => setVoxelTarget(voxelsFromSlider(+(e.target as HTMLInputElement).value))} />
              <div class="res-ends"><span>{t('run.fastest')}</span><span>{t('run.most')}</span></div>
            </div>
            <DesignSetupPanel part="extra" advanced {...setupProps} />
          </details>
        )}
        <div class="seg gd-speed" role="group" aria-label={t('gd.speed')}>
          {(['fast', 'accurate'] as Mode[]).map((m) => (
            <button key={m} class={mode === m ? 'on' : ''} aria-pressed={mode === m} disabled={!!running} onClick={() => setMode(m)}>{t(`run.${m}` as Key)}</button>
          ))}
        </div>
        {running ? (
          <div class="progress">
            <div>{studyNote ?? t(`stage.${running.stage}` as Key)}</div>
            <div class="bar"><div style={{ width: `${Math.round(running.fraction * 100)}%` }} /></div>
            <button onClick={() => setAskCancel(true)}>{t('run.cancel')}</button>
          </div>
        ) : studyOn && advanced ? (
          <button class="primary" data-study-run disabled={!model || studyCount({ ...studyParams, materials: studyParams.materials.length ? studyParams.materials : [material.id] }) < 1}
            onClick={() => void runStudy()}>{t('study.run')}</button>
        ) : (
          <button class="primary" data-gd-run disabled={!model} onClick={() => optimize()}>{t('design.run')}</button>
        )}
        {runError && <p class="error">{runError}</p>}
        <small class="muted">{t('design.note')}</small>
      </section>
    </>
  );

  return (
    <div class={`app ${advanced ? 'advanced' : 'essential'} ${gd ? 'prog-gd' : 'prog-check'} ${dark ? 'dark' : ''}`}>
      <header>
        <div class="brand">
          <span class="logo" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="30" height="30"><path d="M4 24 L13 15 L17 19 L28 8" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" /><circle cx="17" cy="19" r="3.6" fill="#e11d48" /></svg>
          </span>
          <h1>{t('app.title')}</h1>
          {app && (
            <button class="app-pill" data-app-pill={app} onClick={() => setApp(null)} title={t('app.switch')}>
              <Icon name={gd ? 'shape' : 'run'} size={16} />{t(gd ? 'app.gd' : 'app.check')}<Icon name="chevron" size={14} />
            </button>
          )}
        </div>
        <div class="seg mode-switch" role="group" aria-label={t('adv.label')}>
          <button class={!advanced ? 'on' : ''} aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Essential</button>
          <button class={advanced ? 'on' : ''} aria-pressed={advanced} onClick={() => setAdvanced(true)}>Advanced</button>
        </div>
        <div class="header-right">
          {advanced && (
            <div class="seg" role="group" aria-label={t('unit.label')}>
              {(['kg', 'N'] as ForceUnit[]).map((u) => (
                <button class={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{u}</button>
              ))}
            </div>
          )}
          <Info label={t('disclaimer.badge')} text={help('disclaimer', !advanced)} class="badge-warn" align="right" />
          <button class="theme-btn" onClick={() => setDark(!dark)} title={dark ? t('theme.light') : t('theme.dark')} aria-label={dark ? t('theme.light') : t('theme.dark')}>
            <Icon name={dark ? 'sun' : 'moon'} size={18} />
          </button>
          <button class="lang" onClick={() => setLang(lang === 'de' ? 'en' : 'de')}>{t('lang.switch')}</button>
        </div>
      </header>
      {!app && (
        <div class="start" role="dialog" aria-label={t('app.chooseTitle')}>
          <h2>{t('app.chooseTitle')}</h2>
          {model && <p class="muted">{t('app.keepsModel', { name: model.name })}</p>}
          <div class="start-cards">
            {(['check', 'gd'] as AppKind[]).map((k) => (
              <button key={k} class={`start-card sc-${k}`} data-app={k} onClick={() => { switchApp(k); setApp(k); }}>
                <span class="start-ic"><Icon name={k === 'gd' ? 'shape' : 'run'} size={30} /></span>
                <strong>{t(k === 'gd' ? 'app.gd' : 'app.check')}</strong>
                <span>{t(k === 'gd' ? 'app.gdText' : 'app.checkText')}</span>
                <small class="muted">{t(k === 'gd' ? 'app.gdSteps' : 'app.checkSteps')}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <main inert={!app || undefined}>
        <aside class={`${showResult ? 'result-mode' : ''} ${activeSec && !showResult ? 'focusing' : ''}`}>
          {assigning ? assignPanel : showResult && result && ev && fieldContext ? (
            <ResultPanel
              result={result}
              showUnmapped={showUnmapped}
              onShowUnmapped={setShowUnmapped}
              ev={ev}
              view={view}
              onView={setView}
              advanced={advanced}
              unit={unitK}
              material={material}
              materials={materials}
              limits={limits}
              printVec={layerVec}
              infill={!!storedRes?.print}
              supportNames={(storedRes?.supports ?? supports).map(supportName)}
              probes={probes}
              onProbes={setProbes}
              fieldContext={fieldContext}
              displayCase={displayCase}
              band={bandShown}
              onMaterial={setMatId}
              onBack={() => { setView({ ...view, probeMode: false }); setScreen('edit'); }}
              onSave={saveResult}
              onCsv={saveCsv}
              bridge={origin && model !== origin.model
                ? { text: t('app.bridgeBack'), label: t('app.backToGd'), act: backToDesign }
                : { text: t('app.bridgeToGd'), label: t('app.toGd'), act: () => switchApp('gd') }}
            />
          ) : gd && screen === 'design' && design ? (
            <DesignPanel design={design.res} target={design.volume} mode={design.mode} sfTarget={design.sfTarget} check={design.check}
              showPart={showPart} onShowPart={setShowPart}
              onStl={saveDesignStl} on3mf={() => void saveDesign3mf()} onBack={() => setScreen(fromStudy && study ? 'study' : 'edit')} onVerify={design.model === model ? verifyDesign : null}
              onRetarget={design.model === model && !running ? retargetDesign : null} />
          ) : gd && screen === 'study' && study ? (
            <StudyPanel cards={study.variants} selected={studySel} onSelect={setStudySel} onOpen={(i) => void openVariant(i)}
              onBack={() => setScreen('edit')} onResume={study.model === model && !running ? () => void runStudy(true) : null} />
          ) : gd ? gdPanel : checkPanel}
        </aside>

        <div class="stage">
          <div class="viewer" ref={viewerHost}
            onDragOver={(e) => { e.preventDefault(); if (!model) setDragOver(true); }}
            onDrop={(e) => { if (!model) onDropFile(e); else e.preventDefault(); }} />
          {!model && !assigning && <div class="empty">{t('import.drop')}</div>}
          {assigning && <div class="probe-hint">{t('bodies.clickHint')}</div>}
          {model && grid > 0 && !assigning && <div class="grid-label">{t('view.grid', { mm: fmt(grid, grid < 1 ? 1 : 0) })}</div>}
          {!showResult && screen !== 'design' && screen !== 'study' && model && !assigning && tool !== 'none' && guide <= 0 && (
            <div class="probe-hint">{areaSelect ? t(selMode === 'brush' ? 'sel.tipBrush' : 'sel.tipLasso') : t(`hint.${tool}` as Key)}</div>
          )}
          {showResult && result && ev && (
            <ViewBar view={{ ...view, field }} onView={setView} ev={evView ?? ev} limits={limits} advanced={advanced}
              multiMaterial={!!result.data.base.parts?.length} peeqActive={peeqActive}
              layerActive={!!layerVec} range={range} axisRange={(a) => axisRange(result.data, a)} allowable={ev.allowable} hasExcluded={!!excluded?.some((x) => x === 1)}
              deformFactor={deformScale(size, refDisp, view.deformed && !view.section, advanced && view.trueScale)} maxDisp={(evView ?? ev).maxDisplacement} />
          )}
          {showResult && advanced && view.probeMode && <div class="probe-hint">{t('probe.hint')}</div>}
          {guide !== 0 && !gd && model && !assigning && (
            <Guide key={Math.abs(guide)} open={guide > 0} setOpen={(o) => setGuide((g) => (o ? Math.abs(g) : -Math.abs(g)))}
              screen={screen === 'study' ? 'design' : screen} running={!!running} runError={runError}
              tool={tool} setTool={setTool}
              supports={supports} undoSupport={() => setSupports(supports.slice(0, -1))} clearSupports={() => setSupports([])}
              loads={loads.map((l, i) => ({ id: l.id, kg: l.kg, dir: l.dir, color: LOAD_COLORS[i % LOAD_COLORS.length] }))}
              updLoad={updLoad} removeLoad={(id) => setLoads(loads.filter((l) => l.id !== id))} clearLoads={() => setLoads([])}
              unit={unitK === 'N' ? 'N' : t('bc.kg')} forceFactor={forceFactor}
              sizeHint={info?.hint ? { hint: info.hint, size: info.size } : null} onRescale={rescale}
              quickMaterials={GUIDE_MATERIALS.map((id) => materials.find((m) => m.id === id)).filter((m): m is Material => !!m)
                .map((m) => ({ id: m.id, label: matName(m), sub: t(materialGroups([m])[0].label) }))}
              matId={matId} matLabel={matName(material)} onMaterial={setMatId} onMoreMaterials={() => setShowTable(true)}
              isPrintable={(id) => printable(materials.find((m) => m.id === id) ?? material)}
              printed={printed} setPrinted={setPrinted} setPrintVec={setPrintVec} circleD={circleD} setCircleD={setCircleD}
              mode={mode} setMode={setMode} onRun={requestRun}
              verdict={guideVerdict} onEdit={() => setScreen('edit')} onOptimize={() => switchApp('gd')}
              viewFrom={(d) => viewer.current?.viewFrom(d)} onInset={(px) => viewer.current?.setInsetRight(px)} />
          )}
        </div>
      </main>
      <footer>{t('footer')}</footer>

      {showTable && (
        <MaterialTable
          materials={materials}
          selected={matId}
          onSelect={setMatId}
          limits={limits}
          advanced={advanced}
          onChange={setMaterials}
          onLimits={setLimits}
          onClose={() => setShowTable(false)}
        />
      )}
      {running && <RunningModal key={studyNote ?? ''} note={studyNote} run={running} input={runInput.current} topo={runTopo.current} unit={unitK} onCancel={() => setAskCancel(true)} />}
      {running && askCancel && (
        <Confirm title={t('cancel.title')} yes={t('cancel.yes')} no={t('cancel.no')} danger onYes={cancel} onNo={() => setAskCancel(false)}>
          <p>{t('cancel.text')}</p>
        </Confirm>
      )}
      {longRun && (() => {
        const dur = (sec: number) => (sec < 90 ? t('long.sec', { n: fmt(Math.max(1, sec), 0) }) : t('long.min', { n: fmt(sec / 60, sec < 600 ? 1 : 0) }));
        const finer = Math.cbrt(voxelTarget / longRun.rec);
        const k = (v: number) => `${(v / 1000).toLocaleString(lang)}k`;
        const close = () => setLongRun(null);
        return (
          <div class="modal confirm-back" onClick={close}>
            <div class="dialog confirm long-run" role="alertdialog" aria-modal="true" aria-label={t('long.title')} onClick={(e) => e.stopPropagation()}>
              <h2>{t('long.title')}</h2>
              <div class="long-est">
                <div><span>{t('long.now', { v: k(voxelTarget) })}</span><strong>≈ {dur(longRun.est)}</strong></div>
                <div class="rec"><span>{t('long.recLabel', { v: k(longRun.rec) })}</span><strong>≈ {dur(longRun.recEst)}</strong></div>
              </div>
              <p>{t('long.gain', { f: fmt(finer, 1) })}</p>
              {longRun.stable && <p class="ok-note"><Icon name="check" size={14} />{t('long.stable')}</p>}
              {(nl.plastic || nl.geometric) && <p class="muted small">{t('long.nl')}</p>}
              <p class="muted small">{t('long.estNote')}</p>
              <div class="row confirm-actions">
                <button class="primary" data-long-rec autoFocus onClick={() => { setVoxelTarget(longRun.rec); setLongRun(null); setPendingRec(true); }}>
                  {t('long.useRec', { v: k(longRun.rec) })}
                </button>
                <button data-long-anyway onClick={() => { close(); run(); }}>{t('long.anyway')}</button>
                <button class="link" onClick={close}>{t('long.back')}</button>
              </div>
            </div>
          </div>
        );
      })()}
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
  selected: string;
  onSelect: (id: string) => void;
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
    { key: 'layer', label: 'material.layer', step: 0.05 },
    { key: 'elongation', label: 'material.elongation', step: 0.5 },
    { key: 'compression', label: 'material.compression', step: 0.05 },
  ];
  // shown value: optional fields fall back to what the analysis uses
  const shown = (m: Material, k: keyof Material): number =>
    k === 'layer' ? m.layer ?? DEFAULT_LAYER_FACTOR
      : k === 'elongation' ? m.elongation ?? DEFAULT_MATERIALS.find((d) => d.id === m.id)?.elongation ?? 5
        : k === 'compression' ? compressionRatio(m) : (m[k] as number);
  const update = (id: string, key: keyof Material, value: number) => {
    const next = props.materials.map((m) => (m.id === id ? { ...m, [key]: value } : m));
    if (next.every(validMaterial)) props.onChange(next);
  };
  const current = props.materials.find((m) => m.id === props.selected);
  const [open, setOpen] = useState<Set<Key>>(() => new Set(materialGroups(current ? [current] : []).map((g) => g.label)));
  const toggle = (k: Key) => { const n = new Set(open); if (n.has(k)) n.delete(k); else n.add(k); setOpen(n); };
  return (
    <div class="modal" onClick={props.onClose}>
      <div class={`dialog mat-dialog ${props.advanced ? 'adv' : ''}`} onClick={(e) => e.stopPropagation()}>
        <h2>{t(props.advanced ? 'material.chooseEdit' : 'material.choose')}</h2>
        {materialGroups(props.materials).map((g) => (
          <div class={`mat-cat ${open.has(g.label) ? 'open' : ''}`}>
            <button class="mat-cat-head" aria-expanded={open.has(g.label)} onClick={() => toggle(g.label)}>
              <Icon name="chevron" size={16} class="mat-cat-chev" />{t(g.label)}<span class="muted small">{g.items.length}</span>
            </button>
            {open.has(g.label) && (props.advanced ? (
              <table class="mat">
                <thead><tr><th>{t('material.name')}</th>{fields.map((f) => <th>{t(f.label)}</th>)}</tr></thead>
                <tbody>
                  {g.items.map((m) => (
                    <tr class={m.id === props.selected ? 'sel' : ''}>
                      <td><label class="mat-radio"><input type="radio" name="mat" checked={m.id === props.selected}
                        onChange={() => props.onSelect(m.id)} />{matName(m)}</label></td>
                      {fields.map((f) => (
                        <td>
                          {f.key === 'layer' && m.category !== 'plastic' ? <span class="muted">–</span> : (
                            <input type="number" step={f.step} value={shown(m, f.key)}
                              onChange={(e) => update(m.id, f.key, +(e.target as HTMLInputElement).value)} />
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <ul class="mat-list">
                {g.items.map((m) => (
                  <li>
                    <button class={`mat-item ${m.id === props.selected ? 'sel' : ''}`} aria-pressed={m.id === props.selected}
                      onClick={() => { props.onSelect(m.id); props.onClose(); }}>
                      <strong>{matName(m)}</strong>
                      {matDesc(m) && <span class="muted">{matDesc(m)}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            ))}
          </div>
        ))}
        {props.advanced && (
          <>
            <p class="help">{t('material.strength')} <Info text={t('material.strengthHelp')} /> · {t('material.reduction')} <Info text={t('material.reductionHelp')} /> · {t('material.elongation')} <Info text={t('material.elongationHelp')} /> · {t('material.compression')} <Info text={t('material.compressionHelp')} /></p>
            <h3>{t('limits.title')} <Info text={t('limits.help')} /></h3>
            <div class="row">
              <label>{t('limits.green')} <input type="number" step={0.1} min={0.1} value={props.limits.green}
                onChange={(e) => { const g = +(e.target as HTMLInputElement).value; if (g > 0 && g >= props.limits.yellow) props.onLimits({ ...props.limits, green: g }); }} /></label>
              <label>{t('limits.yellow')} <input type="number" step={0.1} min={0.1} value={props.limits.yellow}
                onChange={(e) => { const y = +(e.target as HTMLInputElement).value; if (y > 0 && y <= props.limits.green) props.onLimits({ ...props.limits, yellow: y }); }} /></label>
            </div>
          </>
        )}
        <div class="row end">
          {props.advanced && <button onClick={() => { props.onChange(DEFAULT_MATERIALS.map((m) => ({ ...m }))); props.onLimits({ green: 2, yellow: 1.2 }); }}>
            {t('material.reset')}
          </button>}
          <button class="primary" onClick={props.onClose}>{t('material.close')}</button>
        </div>
      </div>
    </div>
  );
}
