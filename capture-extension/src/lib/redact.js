// Anything whose name matches this is never stored, shown, or exported.
// uid/keyUid/owner ids identify your account; apiKey, token and session values would let someone act as you.
export const SENSITIVE = /api.?key|uid|user.?id|owner|account|pass|pwd|^pw$|token|session|secret|auth|e-?mail|cookie|login|phone|address/i;

export const isSensitive = (name) => SENSITIVE.test(String(name || ""));

export function redactUrl(url) {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (isSensitive(k)) u.searchParams.set(k, "[redacted]");
    return u.href;
  } catch { return String(url); }
}

export function redactJson(value, depth = 0) {
  if (depth > 20 || value == null) return value;
  if (Array.isArray(value)) return value.map((v) => redactJson(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = isSensitive(k) ? "[redacted]" : redactJson(v, depth + 1);
    return out;
  }
  return value;
}

// For plain text we can't parse: drop anything that looks like key=value with a sensitive key.
export function redactText(text) {
  return String(text).replace(/([A-Za-z_\-]*(?:api.?key|key.?uid|pass\w*|token|session\w*|secret|auth\w*|email)[A-Za-z_\-]*)(["']?\s*[:=]\s*["']?)([^"'&\s,}]+)/gi, "$1$2[redacted]");
}
