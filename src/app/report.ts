/** Saved result formats: a printable HTML report and a CSV of the key values. */
import { fmt, t, type Key } from '../i18n';

export interface ReportValue {
  label: string;
  value: number | string;
  unit: string;
  digits?: number;
}

export interface ReportInput {
  name: string;
  dims: number[];
  material: string;
  print: string;
  load: string | null;
  rating: 'green' | 'yellow' | 'red';
  title: string;
  text: string;
  /** expected failure (characteristic, without reduction) */
  expected?: string | null;
  breakAt: string | null;
  rec: string | null;
  accuracy: string | null;
  warnings: string[];
  values: ReportValue[];
  mesh: string;
  view: string;
  image: string;
  date: Date;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const show = (v: ReportValue) => (typeof v.value === 'number' ? (Number.isFinite(v.value) ? fmt(v.value, v.digits ?? 2) : '∞') : v.value);

const COLORS = { green: '#16a34a', yellow: '#d97706', red: '#dc2626' };

/** Self-contained page (picture embedded) that prints well and can be saved as PDF from the browser. */
export function reportHtml(r: ReportInput, lang: string): string {
  const row = (k: string, v: string) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const L = (k: Key) => esc(t(k));
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${L('report.title')} – ${esc(r.name)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2933; max-width: 820px; margin: 24px auto; padding: 0 20px; }
  h1 { font-size: 1.5rem; margin: 0 0 2px; } .sub { color: #66717e; margin: 0 0 18px; }
  h2 { font-size: 1rem; margin: 22px 0 6px; border-bottom: 1px solid #e3e6ea; padding-bottom: 4px; }
  .verdict { border-left: 6px solid ${COLORS[r.rating]}; background: #f7f8fa; padding: 10px 14px; border-radius: 6px; }
  .verdict strong { font-size: 1.15rem; color: ${COLORS[r.rating]}; } .verdict p { margin: 6px 0 0; }
  .warn { background: #fff7e6; border-left: 3px solid #f08c00; padding: 6px 10px; margin: 6px 0; }
  img { width: 100%; border: 1px solid #e3e6ea; border-radius: 6px; }
  table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid #eef0f2; }
  th { font-weight: 500; color: #4b5563; width: 45%; } td { font-variant-numeric: tabular-nums; }
  footer { margin-top: 28px; color: #8a94a0; font-size: 12px; }
  @media print { body { margin: 0; } .verdict, .warn { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head><body>
<h1>${L('report.title')}: ${esc(r.name)}</h1>
<p class="sub">${L('report.date')}: ${esc(r.date.toLocaleString(lang))}</p>
<div class="verdict"><strong>${esc(r.title)}</strong><p>${esc(r.text)}</p>
${r.expected ? `<p>${esc(r.expected)}</p>` : ''}${r.breakAt ? `<p>${esc(r.breakAt)}</p>` : ''}${r.rec ? `<p>${esc(r.rec)}</p>` : ''}${r.accuracy ? `<p>${esc(r.accuracy)}</p>` : ''}</div>
${r.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('\n')}
<h2>${L('report.view')}: ${esc(r.view)}</h2>
<img src="${r.image}" alt="">
<h2>${L('report.model')}</h2>
<table>${row(t('report.model'), r.name)}${row(t('report.size'), r.dims.map((d) => fmt(d, 1)).join(' × ') + ' mm')}
${row(t('report.material'), r.material)}${row(t('report.print'), r.print)}${r.load ? row(t('report.load'), r.load) : ''}</table>
<h2>${L('report.values')}</h2>
<table>${r.values.map((v) => row(v.label, `${show(v)}${v.unit ? ' ' + v.unit : ''}`)).join('')}${row(t('report.mesh'), r.mesh)}</table>
<footer>${L('disclaimer')}<br>${L('report.footer')}</footer>
</body></html>
`;
}

/** Key values as CSV (semicolon separated, numbers with a decimal point): quantity; value; unit. */
export function valuesCsv(values: ReportValue[], head: [string, string][]): string {
  const q = (s: string) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = ['quantity;value;unit', ...head.map(([k, v]) => `${q(k)};${q(v)};`)];
  for (const v of values) {
    const val = typeof v.value === 'number' ? (Number.isFinite(v.value) ? String(+v.value.toPrecision(6)) : 'inf') : v.value;
    lines.push(`${q(v.label)};${q(val)};${q(v.unit)}`);
  }
  return lines.join('\n') + '\n';
}
