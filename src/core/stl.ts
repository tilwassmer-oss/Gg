/** STL (binary + ASCII) reader and binary writer. Returns a triangle soup (9 floats per triangle). */

export function parseSTL(buf: ArrayBuffer): Float32Array {
  if (isBinarySTL(buf)) return parseBinary(buf);
  return parseASCII(new TextDecoder().decode(buf));
}

function isBinarySTL(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 84) return false;
  const n = new DataView(buf).getUint32(80, true);
  if (84 + n * 50 === buf.byteLength) return true;
  // Some ASCII files start with "solid"; binary files may too, so size check wins above.
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 512)));
  return !/^\s*solid[\s\S]*facet/.test(head);
}

function parseBinary(buf: ArrayBuffer): Float32Array {
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  const out = new Float32Array(n * 9);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // normal
    for (let k = 0; k < 9; k++) {
      out[t * 9 + k] = dv.getFloat32(o, true);
      o += 4;
    }
    o += 2;
  }
  return out;
}

function parseASCII(text: string): Float32Array {
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  const vals: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) vals.push(+m[1], +m[2], +m[3]);
  const n = Math.floor(vals.length / 9) * 9;
  return new Float32Array(vals.slice(0, n));
}

export function writeBinarySTL(soup: ArrayLike<number>): ArrayBuffer {
  const n = Math.floor(soup.length / 9);
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12;
    for (let k = 0; k < 9; k++) {
      dv.setFloat32(o, soup[t * 9 + k], true);
      o += 4;
    }
    o += 2;
  }
  return buf;
}
