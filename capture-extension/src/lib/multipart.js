// Parses a raw multipart/form-data body (Unity builds these itself and sends them as bytes).
// Returns [{ name, filename, type, bytes: Uint8Array }].

const enc = new TextEncoder();
const dec = new TextDecoder();

export function boundaryFrom(contentType) {
  const m = /boundary=("?)([^";]+)\1/i.exec(contentType || "");
  return m ? m[2].trim() : null;
}

function indexOf(hay, needle, from) {
  const first = needle[0];
  const last = hay.length - needle.length;
  for (let i = hay.indexOf(first, from); i !== -1 && i <= last; i = hay.indexOf(first, i + 1)) {
    let ok = true;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}

export function parseMultipart(bytes, contentType) {
  const boundary = boundaryFrom(contentType);
  if (!boundary) return null;
  const delim = enc.encode("--" + boundary);
  const parts = [];

  let pos = indexOf(bytes, delim, 0);
  if (pos === -1) return null;
  while (pos !== -1) {
    let after = pos + delim.length;
    if (bytes[after] === 0x2d && bytes[after + 1] === 0x2d) break; // closing "--"
    // skip to end of the delimiter line
    while (after < bytes.length && bytes[after] !== 0x0a) after++;
    const start = after + 1;
    // next delimiter must be preceded by CRLF
    let next = indexOf(bytes, delim, start);
    while (next !== -1 && !(bytes[next - 2] === 0x0d && bytes[next - 1] === 0x0a)) next = indexOf(bytes, delim, next + 1);
    const end = next === -1 ? bytes.length : next - 2; // strip exactly one CRLF
    const part = bytes.subarray(start, end);

    const sep = indexOf(part, enc.encode("\r\n\r\n"), 0);
    if (sep !== -1) {
      const head = dec.decode(part.subarray(0, sep));
      const body = part.subarray(sep + 4);
      const disp = /content-disposition:([^\r\n]*)/i.exec(head)?.[1] || "";
      const name = /\bname="([^"]*)"/i.exec(disp)?.[1] ?? "";
      const filename = /\bfilename="([^"]*)"/i.exec(disp)?.[1] ?? "";
      const type = /content-type:\s*([^\r\n]*)/i.exec(head)?.[1]?.trim() ?? "";
      parts.push({ name, filename, type, bytes: body });
    }
    pos = next;
  }
  return parts;
}
