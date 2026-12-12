/**
 * Minimal 3MF writer (3MF Core Specification 1.3): one object with one mesh, units mm, packed into a ZIP of its own
 * (local headers, central directory, CRC-32). With `deflate` (e.g. CompressionStream('deflate-raw')) the model is
 * compressed, otherwise stored.
 */
import type { Surface } from './geometry';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

/** the model XML of a surface (vertices with 6 significant digits, enough for µm at metre size) */
export function modelXml(s: Surface, name: string): string {
  const p = s.positions, ix = s.indices;
  const esc = (t: string) => t.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    ` <metadata name="Title">${esc(name)}</metadata>\n <metadata name="Application">BreakPoint</metadata>\n`,
    ' <resources>\n  <object id="1" type="model">\n   <mesh>\n    <vertices>\n',
  ];
  const f = (v: number) => String(+v.toPrecision(7));
  for (let v = 0; v < p.length; v += 3) parts.push(`     <vertex x="${f(p[v])}" y="${f(p[v + 1])}" z="${f(p[v + 2])}"/>\n`);
  parts.push('    </vertices>\n    <triangles>\n');
  for (let t = 0; t < ix.length; t += 3) parts.push(`     <triangle v1="${ix[t]}" v2="${ix[t + 1]}" v3="${ix[t + 2]}"/>\n`);
  parts.push('    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build>\n  <item objectid="1"/>\n </build>\n</model>\n');
  return parts.join('');
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n';
const RELS = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n';

/** ZIP archive of the given files (method 8 = deflate where `deflate` is given and makes the file smaller, else 0) */
export async function zip(files: { name: string; data: Uint8Array }[], deflate?: (d: Uint8Array) => Promise<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data);
    let body = f.data, method = 0;
    if (deflate) {
      const z = await deflate(f.data);
      if (z.length < f.data.length) { body = z; method = 8; }
    }
    const loc = new Uint8Array(30 + name.length), dv = new DataView(loc.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, method, true);
    dv.setUint16(10, 0, true); dv.setUint16(12, 0x21, true); // 1980-01-01 00:00
    dv.setUint32(14, crc, true); dv.setUint32(18, body.length, true); dv.setUint32(22, f.data.length, true);
    dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
    loc.set(name, 30);
    const cen = new Uint8Array(46 + name.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true); cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
    cen.set(name, 46);
    chunks.push(loc, body);
    central.push(cen);
    offset += loc.length + body.length;
  }
  const cenSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let o = 0;
  for (const c of all) { out.set(c, o); o += c.length; }
  return out;
}

/** deflate with the browser's CompressionStream (null where it is missing) */
export function streamDeflate(): ((d: Uint8Array) => Promise<Uint8Array>) | undefined {
  if (typeof CompressionStream === 'undefined') return undefined;
  return async (d) => new Uint8Array(await new Response(new Blob([d as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
}

/** a 3MF package of one mesh */
export function make3mf(s: Surface, name: string, deflate = streamDeflate()): Promise<Uint8Array> {
  return zip([
    { name: '[Content_Types].xml', data: enc.encode(CONTENT_TYPES) },
    { name: '_rels/.rels', data: enc.encode(RELS) },
    { name: '3D/3dmodel.model', data: enc.encode(modelXml(s, name)) },
  ], deflate);
}
