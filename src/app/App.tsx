import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AnalysisInput, Mode } from '../core/analysis';
import { MODE_TARGET } from '../core/analysis';
import type { Limits } from '../core/evaluate';
import { DEFAULT_MATERIALS, type Material } from '../core/materials';
import {
  checkMesh, floodSelect, floodSelectSmooth, fromSoup, meshBBox, meshVolume, scaleHint, scaleMesh,
  triangleAdjacency, triangleNormal, type TriMesh, type Vec3,
} from '../core/mesh';
import type { SupportType } from '../core/supports';
import { evaluateScenario, factors } from '../core/whatif';
import { fmt, getLang, onLangChange, setLang, t, type Key } from '../i18n';
import { Viewer, type ArrowSpec } from '../viewer/viewer';
import type { PublicResult, WorkerOut } from '../worker/analysis.worker';
import { exampleBracket } from './examples';
import { importFile } from './importers';
import { Info } from './Info';
import { decodeProject, download, encodeProject, PROJECT_EXT, ProjectError } from './project';
import { ResultPanel, ViewBar, type ViewState } from './ResultScreen';
import { axisRange, nodeLookup, sectionView, surfaceView } from './resultView';
import { loadLimits, loadMaterials, saveLimits, saveMaterials, validMaterial } from './storage';

type Tool = 'none' | SupportType | 'load';
type DirKey = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal';
const DIRS: DirKey[] = ['down', 'up', '+x', '-x', '+y', '-y', 'normal'];
const DIR_VEC: Record<Exclude<DirKey, 'normal'>, Vec3> = {
  down: [0, 0, -1], up: [0, 0, 1], '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0],
};
const LOAD_COLORS = ['#ea7317', '#d9480f', '#f59f00', '#c2255c'];
export const SUPPORT_COLORS: Record<SupportType, string> = { fixed: '#2f6fdb', slide: '#0ca678', pin: '#7950f2' };
const SUPPORT_ICON: Record<SupportType, string> = { fixed: '📌', slide: '↔', pin: '⚙' };
const SUPPORT_TYPES: SupportType[] = ['fixed', 'slide', 'pin'];
/** neighbour-to-neighbour angle for selecting the wall of a hole */
const PIN_MIN_TOLERANCE = 25;

interface Support {
  id: number;
  type: SupportType;
  triangles: number[];
}

interface LoadRegion {
  id: number;
  triangles: number[];
  kg: number;
  dir: DirKey;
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
  mode: Mode;
}

let nextId = 1;

function regionCentroidNormal(m: TriMesh, tris: number[]): { c: Vec3; n: Vec3 } {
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
  return { c, n: [n[0] / l, n[1] / l, n[2] / l] };
}

function dirVector(m: TriMesh, ld: LoadRegion): Vec3 {
  if (ld.dir === 'normal') {
    const { n } = regionCentroidNormal(m, ld.triangles);
    return [-n[0], -n[1], -n[2]];
  }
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

export function App() {
  useLang();
  const viewerHost = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const worker = useRef<Worker | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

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
  const [selfWeight, setSelfWeight] = useState(true);
  const [mode, setMode] = useState<Mode>('fast');
  const [running, setRunning] = useState<{ stage: string; fraction: number } | null>(null);
  const [stored, setStored] = useState<StoredResult | null>(null);
  const [screen, setScreen] = useState<'edit' | 'result'>('edit');
  const [view, setView] = useState<ViewState>({ kg: 0, mode: 'stress', deformed: false, section: null });
  const [runError, setRunError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [grid, setGrid] = useState(0);

  const material = materials.find((m) => m.id === matId) ?? materials[0];

  // a result stays valid as long as geometry, supports, loads, self weight and mode are unchanged;
  // material changes are handled exactly by the "what if" evaluation (same Poisson ratio assumed)
  const result =
    stored && stored.model === model && stored.supports === supports && stored.loads === loads &&
    stored.selfWeight === selfWeight && stored.mode === mode
      ? stored.res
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
  useEffect(() => {
    if (!result && screen === 'result') setScreen('edit');
  }, [result, screen]);

  const ev = useMemo(
    () => (result ? evaluateScenario(result.data, { kg: view.kg, material, limits }) : null),
    [result, view.kg, material, limits],
  );
  const lookup = useMemo(() => (result ? nodeLookup(result.data) : null), [result]);

  // push markings to the viewer
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model) return;
    const arrows: ArrowSpec[] = loads.map((ld, i) => ({
      origin: regionCentroidNormal(model.mesh, ld.triangles).c,
      dir: dirVector(model.mesh, ld),
      color: LOAD_COLORS[i % LOAD_COLORS.length],
    }));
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
    if (!showResult || !result || !ev) {
      v.setResult(null);
      return;
    }
    const d = result.data;
    const f = factors(d, { kg: view.kg, material });
    const scale = {
      mode: view.mode,
      max: view.mode === 'disp' ? ev.maxDisplacement : ev.maxStress,
      allowable: ev.allowable,
      limits,
    };
    const { colors, disp } = surfaceView(d, f, scale);
    const bb = meshBBox(model.mesh);
    const size = Math.max(...[0, 1, 2].map((k) => bb.max[k] - bb.min[k]));
    const dispScale = view.deformed && ev.maxDisplacement > 0 ? (0.08 * size) / ev.maxDisplacement : 0;
    v.setResult({ positions: d.display.positions, indices: d.display.indices, colors, disp, dispScale, weakPoint: ev.weakPoint });
    if (view.section && lookup) {
      const sec = sectionView(d, lookup, view.section.axis, view.section.at, f, scale);
      v.setSection({ ...view.section, ...sec });
    } else v.setSection(null);
  }, [showResult, result, ev, view, model, material, limits, lookup]);

  // picking
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.pickEnabled = !!model && tool !== 'none' && !running && !showResult;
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
        setLoads([...loads, { id: nextId++, triangles: floodSelect(model.mesh, model.adj, tri, tolerance), kg: 1, dir: 'down' }]);
      } else if (tool !== 'none') {
        const sel = tool === 'pin'
          ? floodSelectSmooth(model.mesh, model.adj, tri, Math.max(tolerance, PIN_MIN_TOLERANCE))
          : floodSelect(model.mesh, model.adj, tri, tolerance);
        setSupports([...supports, { id: nextId++, type: tool, triangles: sel }]);
      }
    };
  }, [model, tool, tolerance, supports, loads, running, showResult]);

  function showModel(m: Model) {
    setSupports([]);
    setLoads([]);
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
    const sups: Support[] = p.supports.map((s) => ({ id: nextId++, type: s.type, triangles: s.triangles }));
    const lds: LoadRegion[] = p.loads.map((l) => ({ id: nextId++, triangles: l.triangles, kg: l.kg, dir: (DIRS as string[]).includes(l.dir) ? (l.dir as DirKey) : 'down' }));
    if (p.material && !materials.some((x) => x.id === p.material.id) && validMaterial(p.material)) setMaterials([...materials, p.material]);
    if (p.material) setMatId(p.material.id);
    setModel(m);
    viewer.current?.setMesh(m.mesh);
    setSupports(sups);
    setLoads(lds);
    setSelfWeight(p.selfWeight);
    setMode(p.mode);
    setRunError(null);
    if (p.result) {
      setStored({ res: p.result, model: m, supports: sups, loads: lds, selfWeight: p.selfWeight, mode: p.mode });
      setView({ kg: p.result.data.base.totalKg, mode: 'stress', deformed: false, section: null });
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
    const bytes = await encodeProject({
      name: model.name,
      mesh: model.mesh,
      bodies: model.bodies,
      material,
      limits,
      mode,
      selfWeight,
      supports: supports.map((s) => ({ type: s.type, triangles: s.triangles })),
      loads: loads.map((l) => ({ triangles: l.triangles, kg: l.kg, dir: l.dir })),
      result,
    });
    download(bytes, baseName(model.name) + PROJECT_EXT);
  }

  function saveImage() {
    const v = viewer.current;
    if (!v || !model) return;
    const url = v.screenshot();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName(model.name)}-${view.mode}.png`;
    a.click();
  }

  function rescale(f: number) {
    if (!model) return;
    showModel({ ...model, mesh: scaleMesh(model.mesh, f) });
  }

  function run() {
    if (!model) return;
    if (supports.length === 0) {
      setRunError(t('run.needFixed'));
      return;
    }
    if (loads.every((l) => !(l.kg > 0)) && !selfWeight) {
      setRunError(t('run.needLoad'));
      return;
    }
    setRunError(null);
    const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    const input: AnalysisInput = {
      mesh: model.mesh,
      material,
      mode,
      supports: supports.map((s) => ({ type: s.type, triangles: s.triangles })),
      loads: loads.map((l) => ({ triangles: l.triangles, kg: l.kg, dir: dirVector(model.mesh, l) })),
      selfWeight,
      limits,
    };
    const snapshot = { model, supports, loads, selfWeight, mode };
    setRunning({ stage: 'voxelize', fraction: 0 });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const msg = e.data;
      if (msg.type === 'progress') setRunning({ stage: msg.stage, fraction: msg.fraction });
      else {
        w.terminate();
        worker.current = null;
        setRunning(null);
        if (msg.type === 'done') {
          setStored({ res: msg.result, ...snapshot });
          setView({ kg: msg.result.data.base.totalKg, mode: 'stress', deformed: false, section: null });
          setScreen('result');
        } else {
          const key = `error.${msg.code}` as Key;
          setRunError(msg.code === 'generic' ? t('error.generic', { msg: msg.message }) : t(key));
        }
      }
    };
    w.onerror = (e) => {
      w.terminate();
      worker.current = null;
      setRunning(null);
      setRunError(t('error.generic', { msg: e.message }));
    };
    w.postMessage({ type: 'run', input });
  }

  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setRunning(null);
  }

  const info = useMemo(() => {
    if (!model) return null;
    const bb = meshBBox(model.mesh);
    const dims = [0, 1, 2].map((d) => bb.max[d] - bb.min[d]);
    return { dims, vol: Math.abs(meshVolume(model.mesh)), hint: scaleHint(bb), size: Math.max(...dims) };
  }, [model]);

  const lang = getLang();
  const onDropFile = (e: DragEvent) => { e.preventDefault(); setDragOver(false); onFile(e.dataTransfer?.files[0]); };

  const editPanel = (
    <>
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
        {supports.map((s, i) => (
          <div class="load support" key={s.id}>
            <span class="swatch" style={{ background: SUPPORT_COLORS[s.type] }} />
            <strong>{t('support.n', { n: i + 1 })}</strong>
            <select value={s.type} aria-label={t('support.type')}
              onChange={(e) => {
                const type = (e.target as HTMLSelectElement).value as SupportType;
                setSupports(supports.map((x) => (x.id === s.id ? { ...x, type } : x)));
              }}>
              {SUPPORT_TYPES.map((ty) => <option value={ty}>{SUPPORT_ICON[ty]} {t(`support.${ty}` as Key)}</option>)}
            </select>
            <button class="icon" title={t('bc.remove')} onClick={() => setSupports(supports.filter((x) => x.id !== s.id))}>✕</button>
          </div>
        ))}
        {loads.map((ld, i) => (
          <div class="load" key={ld.id}>
            <span class="swatch" style={{ background: LOAD_COLORS[i % LOAD_COLORS.length] }} />
            <strong>{t('bc.loadN', { n: i + 1 })}</strong>
            <input type="number" min={0} step={0.1} value={ld.kg}
              onInput={(e) => {
                const kg = Math.max(0, +(e.target as HTMLInputElement).value || 0);
                setLoads(loads.map((l) => (l.id === ld.id ? { ...l, kg } : l)));
              }} />
            <span>{t('bc.kg')}</span>
            <select value={ld.dir} title={t('bc.direction')}
              onChange={(e) => {
                const dir = (e.target as HTMLSelectElement).value as DirKey;
                setLoads(loads.map((l) => (l.id === ld.id ? { ...l, dir } : l)));
              }}>
              {DIRS.map((d) => <option value={d}>{t(`dir.${d}` as Key)}</option>)}
            </select>
            <button class="icon" title={t('bc.remove')} onClick={() => setLoads(loads.filter((l) => l.id !== ld.id))}>✕</button>
          </div>
        ))}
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
          {(['fast', 'accurate'] as Mode[]).map((m) => (
            <label class={mode === m ? 'active' : ''}>
              <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
              <strong>{t(m === 'fast' ? 'run.fast' : 'run.accurate')}</strong>
              <small>{t(m === 'fast' ? 'run.fastHelp' : 'run.accurateHelp')} · ~{fmt(MODE_TARGET[m] / 1000, 0)}k</small>
            </label>
          ))}
        </div>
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
          <Info label={t('disclaimer.badge')} text={t('disclaimer')} class="badge-warn" align="right" />
          <button class="lang" onClick={() => setLang(lang === 'de' ? 'en' : 'de')}>
            {t('lang.switch')}
          </button>
        </div>
      </header>
      <main>
        <aside class={showResult ? 'result-mode' : ''}>
          {showResult && result && ev ? (
            <ResultPanel
              result={result}
              ev={ev}
              view={view}
              onView={setView}
              material={material}
              materials={materials}
              limits={limits}
              onMaterial={setMatId}
              onBack={() => setScreen('edit')}
              onSave={saveProject}
              onImage={saveImage}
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
            <ViewBar view={view} onView={setView} ev={ev} limits={limits} range={(a) => axisRange(result.data, a)} />
          )}
        </div>
      </main>
      <footer>{t('footer')}</footer>

      {showTable && (
        <MaterialTable
          materials={materials}
          limits={limits}
          onChange={setMaterials}
          onLimits={setLimits}
          onClose={() => setShowTable(false)}
        />
      )}
    </div>
  );
}

function MaterialTable(props: {
  materials: Material[];
  limits: Limits;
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
                    <input type="number" step={f.step} value={m[f.key] as number}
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
