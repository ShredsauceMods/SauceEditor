/** Reads "12.5", and sums such as "2*3+1". Null when it isn't a number. */
export function readNumber(text: string): number | null {
  const t = text.replace(/\s|°/g, "").replace(/,/g, ".");
  let i = 0;
  const atom = (): number => {
    if (t[i] === "-") { i++; return -atom(); }
    if (t[i] === "+") { i++; return atom(); }
    if (t[i] === "(") { i++; const v = sum(); if (t[i++] !== ")") return NaN; return v; }
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(t.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return Number(m[0]);
  };
  const product = (): number => { let v = atom(); while (t[i] === "*" || t[i] === "/") { const op = t[i++], b = atom(); v = op === "*" ? v * b : v / b; } return v; };
  const sum = (): number => { let v = product(); while (t[i] === "+" || t[i] === "-") { const op = t[i++], b = product(); v = op === "+" ? v + b : v - b; } return v; };
  const v = sum();
  return t && i === t.length && Number.isFinite(v) ? v : null;
}
