import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AnalysisInput, Mode } from '../core/analysis';
import { MODE_TARGET } from '../core/analysis';
import type { Limits, Rating } from '../core/evaluate';
import { DEFAULT_MATERIALS, type Material } from '../core/materials';
import {
  checkMesh, floodSelect, fromSoup, meshBBox, meshVolume, scaleHint, scaleMesh,
  triangleAdjacency, triangleNormal, type TriMesh, type Vec3,
} from '../core/mesh';
import { fmt, getLang, onLangChange, setLang, t, type Key } from '../i18n';
import { Viewer, type ArrowSpec } from '../viewer/viewer';
import type { PublicResult, WorkerOut } from '../worker/analysis.worker';
import { exampleBracket } from './examples';
import { importFile } from './importers';
import { loadLimits, loadMaterials, saveLimits, saveMaterials, validMaterial } from './storage';

type Tool = 'none' | 'fix' | 'load';
type DirKey = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal';
const DIRS: DirKey[] = ['down', 'up', '+x', '-x', '+y', '-y', 'normal'];
const DIR_VEC: Record<Exclude<DirKey, 'normal'>, Vec3> = {
  down: [0, 0, -1], up: [0, 0, 1], '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0],
};
const LOAD_COLORS = ['#ea7317', '#d9480f', '#f59f00', '#c2255c'];
const FIX_COLOR = '#2f6fdb';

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
  const [tool, setTool] = useState<Tool>('fix');
  const [tolerance, setTolerance] = useState(15);
  const [fixed, setFixed] = useState<{ id: number; triangles: number[] }[]>([]);
  const [loads, setLoads] = useState<LoadRegion[]>([]);
  const [selfWeight, setSelfWeight] = useState(true);
  const [mode, setMode] = useState<Mode>('fast');
  const [running, setRunning] = useState<{ stage: string; fraction: number } | null>(null);
  const [result, setResult] = useState<PublicResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [deformed, setDeformed] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const material = materials.find((m) => m.id === matId) ?? materials[0];

  // viewer lifecycle
  useEffect(() => {
    const v = new Viewer(viewerHost.current!);
    viewer.current = v;
    (window as unknown as { printcheckViewer: Viewer }).printcheckViewer = v;
    return () => v.dispose();
  }, []);

  useEffect(() => saveMaterials(materials), [materials]);
  useEffect(() => saveLimits(limits), [limits]);

  // invalidate results when inputs change
  useEffect(() => {
    setResult(null);
    setRunError(null);
  }, [model, fixed, loads, selfWeight, matId, materials, mode]);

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
        ...fixed.map((f) => ({ color: FIX_COLOR, triangles: f.triangles })),
        ...loads.map((l, i) => ({ color: LOAD_COLORS[i % LOAD_COLORS.length], triangles: l.triangles })),
      ],
      result ? [] : arrows,
    );
  }, [model, fixed, loads, result]);

  // result display
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model) return;
    if (!result) {
      v.setResult(null);
      return;
    }
    const value = new Float32Array(result.vertexStress.length);
    // colour scale: 0 .. robust maximum (spots above it, e.g. directly at clamps, saturate red)
    const vmax = result.maxStress > 0 ? result.maxStress : 1;
    for (let i = 0; i < value.length; i++) value[i] = result.vertexStress[i] / vmax;
    const bb = meshBBox(model.mesh);
    const size = Math.max(...[0, 1, 2].map((d) => bb.max[d] - bb.min[d]));
    const dispScale = deformed && result.maxDisplacement > 0 ? (0.08 * size) / result.maxDisplacement : 0;
    v.setResult({ positions: result.displayPositions, vertexValue: value, vertexDisp: result.vertexDisp, dispScale, weakPoint: result.weakPoint });
  }, [result, deformed, model]);

  // picking
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.pickEnabled = !!model && tool !== 'none' && !running;
    v.onPick = (tri) => {
      if (!model) return;
      const inFixed = fixed.find((f) => f.triangles.includes(tri));
      if (inFixed) {
        setFixed(fixed.filter((f) => f !== inFixed));
        return;
      }
      const inLoad = loads.find((l) => l.triangles.includes(tri));
      if (inLoad) {
        setLoads(loads.filter((l) => l !== inLoad));
        return;
      }
      const sel = floodSelect(model.mesh, model.adj, tri, tolerance);
      if (tool === 'fix') setFixed([...fixed, { id: nextId++, triangles: sel }]);
      else if (tool === 'load') setLoads([...loads, { id: nextId++, triangles: sel, kg: 1, dir: 'down' }]);
    };
  }, [model, tool, tolerance, fixed, loads, running]);

  function setMesh(name: string, soup: Float32Array, bodies: number) {
    const mesh = fromSoup(soup);
    if (mesh.indices.length === 0) throw new Error('empty');
    const chk = checkMesh(mesh);
    const m: Model = { name, mesh, adj: triangleAdjacency(mesh), bodies, ...chk };
    setFixed([]);
    setLoads([]);
    setModel(m);
    viewer.current?.setMesh(mesh);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      const imp = await importFile(file);
      setMesh(file.name, imp.soup, imp.bodies);
    } catch (e) {
      setImportError(t('import.error', { msg: String((e as Error).message ?? e) }));
    } finally {
      setImporting(false);
    }
  }

  function rescale(f: number) {
    if (!model) return;
    const mesh = scaleMesh(model.mesh, f);
    setModel({ ...model, mesh });
    viewer.current?.setMesh(mesh);
  }

  function run() {
    if (!model) return;
    if (fixed.length === 0) {
      setRunError(t('run.needFixed'));
      return;
    }
    if (loads.every((l) => !(l.kg > 0)) && !selfWeight) {
      setRunError(t('run.needLoad'));
      return;
    }
    setRunError(null);
    setResult(null);
    const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    const input: AnalysisInput = {
      mesh: model.mesh,
      material,
      mode,
      fixed: fixed.flatMap((f) => f.triangles),
      loads: loads.map((l) => ({ triangles: l.triangles, kg: l.kg, dir: dirVector(model.mesh, l) })),
      selfWeight,
      limits,
    };
    setRunning({ stage: 'voxelize', fraction: 0 });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const msg = e.data;
      if (msg.type === 'progress') setRunning({ stage: msg.stage, fraction: msg.fraction });
      else {
        w.terminate();
        worker.current = null;
        setRunning(null);
        if (msg.type === 'done') setResult(msg.result);
        else {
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

  const rating: Rating | null = result ? result.rating : null;
  const lang = getLang();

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
        <button class="lang" onClick={() => setLang(lang === 'de' ? 'en' : 'de')}>
          {t('lang.switch')}
        </button>
      </header>
      <div class="disclaimer" role="note">⚠️ {t('disclaimer')}</div>
      <main>
        <aside>
          <section>
            <h2>{t('step.import')}</h2>
            <div
              class={`drop ${dragOver ? 'over' : ''}`}
              onClick={() => fileInput.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); onFile(e.dataTransfer?.files[0]); }}
            >
              <div>{importing ? t('import.loading') : t('import.drop')}</div>
              <small>{t('import.formats')}</small>
              <input
                ref={fileInput}
                type="file"
                accept=".stl,.step,.stp,.obj,.3mf"
                hidden
                onChange={(e) => onFile((e.target as HTMLInputElement).files?.[0])}
              />
            </div>
            <button class="link" onClick={() => setMesh('bracket.stl', exampleBracket(), 1)}>
              {t('import.example')}
            </button>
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
            <h2>{t('step.bc')}</h2>
            <p class="help">{t('bc.help')}</p>
            <div class="tools">
              <button class={tool === 'fix' ? 'active fix' : ''} onClick={() => setTool('fix')}>📌 {t('bc.fix')}</button>
              <button class={tool === 'load' ? 'active load' : ''} onClick={() => setTool('load')}>⬇️ {t('bc.load')}</button>
              <button class={tool === 'none' ? 'active' : ''} onClick={() => setTool('none')}>👁 {t('bc.none')}</button>
            </div>
            <label class="slider">
              {t('bc.tolerance', { deg: tolerance })}
              <input type="range" min={1} max={60} value={tolerance}
                onInput={(e) => setTolerance(+(e.target as HTMLInputElement).value)} />
            </label>
            <p class="fixed-count">
              <span class="swatch" style={{ background: FIX_COLOR }} /> {t('bc.fixedCount', { n: fixed.length })}
            </p>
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
            {(fixed.length > 0 || loads.length > 0) && (
              <button class="link" onClick={() => { setFixed([]); setLoads([]); }}>{t('bc.clear')}</button>
            )}
          </section>

          <section class={model ? '' : 'disabled'}>
            <h2>{t('step.run')}</h2>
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
            {runError && <p class="error">{runError}</p>}
          </section>
        </aside>

        <div class="stage">
          <div class="viewer" ref={viewerHost}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); onFile(e.dataTransfer?.files[0]); }} />
          {!model && <div class="empty">{t('import.drop')}</div>}
          {result && rating && (
            <div class={`result ${rating}`}>
              <h2>{t('result.title')}</h2>
              <div class="light">
                <span class={`lamp red ${rating === 'red' ? 'on' : ''}`} />
                <span class={`lamp yellow ${rating === 'yellow' ? 'on' : ''}`} />
                <span class={`lamp green ${rating === 'green' ? 'on' : ''}`} />
                <div>
                  <strong>{t(`result.${rating}` as Key)}</strong>
                  <div>{t('result.sf')}: <b>{Number.isFinite(result.safetyFactor) ? fmt(result.safetyFactor, 2) : '∞'}</b></div>
                </div>
              </div>
              {result.failsUnderOwnWeight && <p class="error">{t('result.ownWeight')}</p>}
              {result.holdsKg !== null && !result.failsUnderOwnWeight && (
                <p class="holds" title={t('result.holdsHelp')}>
                  {Number.isFinite(result.holdsKg) ? t('result.holds', { kg: fmt(result.holdsKg, result.holdsKg < 10 ? 2 : 1) }) : t('result.holdsInf')}
                </p>
              )}
              <table>
                <tbody>
                  <tr><td>{t('result.maxStress')}</td><td>{fmt(result.maxStress, 2)} MPa</td></tr>
                  <tr><td>{t('result.allowable')}</td><td>{fmt(result.allowable, 1)} MPa</td></tr>
                  <tr><td>{t('result.disp')}</td><td>{fmt(result.maxDisplacement, 3)} mm</td></tr>
                  <tr><td>{t('result.mass')}</td><td>{fmt(result.massG, 1)} g</td></tr>
                </tbody>
              </table>
              <p class="help">{t('result.weak')}</p>
              {result.warnings.map((w) => <p class="warn">{t(`warn.${w}` as Key)}</p>)}
              <label class="check">
                <input type="checkbox" checked={deformed} onChange={(e) => setDeformed((e.target as HTMLInputElement).checked)} />
                {t('result.showDeformed')}
              </label>
              <div class="legend">
                <span>{t('legend.low')}</span><div class="ramp" /><span>{t('legend.high', { v: fmt(result.maxStress, 1) })}</span>
              </div>
              <small class="details">
                {t('result.details', { voxels: result.voxels.toLocaleString(), h: fmt(result.voxelSize, 2), time: fmt(result.seconds, 1) })}
              </small>
            </div>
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
        <p class="help">{t('material.reductionHelp')}</p>
        <h3>{t('limits.title')}</h3>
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
