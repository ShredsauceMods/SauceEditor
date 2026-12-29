// Runs in the page's own JavaScript world (MAIN) at document_start, before the game loads.
// It watches the game's network calls (XMLHttpRequest and fetch) WITHOUT changing them,
// copies the interesting ones, and hands the copies to relay.js via window.postMessage.
// Everything is wrapped in try/catch: a bug here must never break the game.
(() => {
  if (window.__ssCaptureHooked) return;
  window.__ssCaptureHooked = true;

  const MARK = "__ssCapture_v1";
  const MAX_BODY = 64 * 1024 * 1024; // ignore anything bigger than 64 MB

  // Static game files we never care about (engine, asset bundles, media).
  const ASSET_RE = /(\.(wasm|data|unityweb|framework\.js|loader\.js|js|css|png|jpe?g|webp|gif|svg|mp3|ogg|wav|woff2?|ttf|br|gz)(\?|$))|\/assets\//i;
  // Calls whose bodies are worth copying: the API, and anything mentioning levels.
  const BODY_RE = /\/api\/|level/i;

  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return String(u); } };
  const wanted = (url) => !ASSET_RE.test(new URL(url, location.href).pathname);
  const wantBody = (url) => BODY_RE.test(url);

  async function toTransferable(body) {
    // Returns {kind, data} where data is a string, ArrayBuffer, or list of form entries.
    if (body == null) return { kind: "none", data: null };
    if (typeof body === "string") return { kind: "text", data: body };
    if (body instanceof URLSearchParams) return { kind: "text", data: body.toString() };
    if (body instanceof ArrayBuffer) return { kind: "bytes", data: body.slice(0) };
    if (ArrayBuffer.isView(body)) {
      return { kind: "bytes", data: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
    }
    if (body instanceof Blob) return { kind: "bytes", data: await body.arrayBuffer() };
    if (body instanceof FormData) {
      const entries = [];
      for (const [name, value] of body.entries()) {
        if (typeof value === "string") entries.push({ name, value });
        else entries.push({ name, filename: value.name || "", type: value.type || "", bytes: await value.arrayBuffer() });
      }
      return { kind: "formdata", data: entries };
    }
    return { kind: "unknown", data: null };
  }

  function post(rec) {
    try {
      const transfer = [];
      const collect = (x) => { if (x && x.data instanceof ArrayBuffer) transfer.push(x.data); };
      collect(rec.request); collect(rec.response);
      if (rec.request && rec.request.kind === "formdata") {
        for (const e of rec.request.data) if (e.bytes) transfer.push(e.bytes);
      }
      window.postMessage({ [MARK]: true, rec }, location.origin, transfer);
    } catch (err) { /* never throw into the game */ }
  }

  function size(x) {
    if (!x || x.data == null) return 0;
    if (typeof x.data === "string") return x.data.length;
    if (x.data instanceof ArrayBuffer) return x.data.byteLength;
    if (Array.isArray(x.data)) return x.data.reduce((n, e) => n + (e.bytes ? e.bytes.byteLength : (e.value || "").length), 0);
    return 0;
  }

  // ---------- XMLHttpRequest (what Unity WebGL normally uses) ----------
  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  const XH = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try { this.__ss = { method: String(method).toUpperCase(), url: abs(url), headers: {} }; } catch {}
    return XO.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try { if (this.__ss && /^content-type$/i.test(k)) this.__ss.headers["content-type"] = String(v); } catch {}
    return XH.call(this, k, v);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const info = this.__ss;
      if (info && wanted(info.url)) {
        const started = Date.now();
        const withBody = wantBody(info.url);
        const reqPromise = withBody ? toTransferable(body).catch(() => ({ kind: "error", data: null }))
                                    : Promise.resolve({ kind: "skipped", data: null });
        this.addEventListener("loadend", async () => {
          try {
            const request = await reqPromise;
            let response = { kind: "skipped", data: null };
            if (withBody && this.status) {
              const rt = this.responseType;
              if (rt === "" || rt === "text") response = { kind: "text", data: this.responseText };
              else if (rt === "arraybuffer" && this.response) response = { kind: "bytes", data: this.response.slice(0) };
              else if (rt === "blob" && this.response) response = { kind: "bytes", data: await this.response.arrayBuffer() };
              else if (rt === "json") response = { kind: "text", data: JSON.stringify(this.response) };
            }
            if (size(request) > MAX_BODY) request.data = null, request.kind = "too-big";
            if (size(response) > MAX_BODY) response.data = null, response.kind = "too-big";
            post({
              via: "xhr", method: info.method, url: info.url, status: this.status,
              requestContentType: info.headers["content-type"] || "",
              responseContentType: this.getResponseHeader("content-type") || "",
              started, ms: Date.now() - started, request, response,
            });
          } catch {}
        });
      }
    } catch {}
    return XS.call(this, body);
  };

  // ---------- test slot: ask the extension whether to swap a level download ----------
  const SWAP_RE = /\/api\/v1\/level\/getLevelInfo\.php/i;
  let swapSeq = 0;
  function askSwap(text) {
    return new Promise((resolve) => {
      const id = `${Date.now()}-${++swapSeq}`;
      const done = (v) => { window.removeEventListener("message", onReply); clearTimeout(timer); resolve(v); };
      const onReply = (ev) => {
        if (ev.source !== window || !ev.data || ev.data[MARK + "_swapReply"] !== id) return;
        done(typeof ev.data.text === "string" ? ev.data.text : null);
      };
      const timer = setTimeout(() => done(null), 5000); // never hold the game up for long
      window.addEventListener("message", onReply);
      window.postMessage({ [MARK + "_swapAsk"]: id, text }, location.origin);
    });
  }

  // ---------- fetch ----------
  const F = window.fetch;
  if (F) {
    window.fetch = function (input, init) {
      let info = null;
      try {
        const url = abs(input instanceof Request ? input.url : input);
        if (wanted(url)) {
          const method = String((init && init.method) || (input instanceof Request ? input.method : "GET")).toUpperCase();
          let ct = "";
          const h = (init && init.headers) || (input instanceof Request ? input.headers : null);
          if (h) ct = new Headers(h).get("content-type") || "";
          info = { url, method, ct, started: Date.now(), withBody: wantBody(url) };
          if (info.withBody) {
            info.req = (init && "body" in init)
              ? toTransferable(init.body)
              : (input instanceof Request ? input.clone().arrayBuffer().then((b) => ({ kind: "bytes", data: b })) : Promise.resolve({ kind: "none", data: null }));
            info.req = info.req.catch(() => ({ kind: "error", data: null }));
          }
        }
      } catch { info = null; }
      const p = F.apply(this, arguments);
      if (info) {
        p.then(async (res) => {
          try {
            // Clone right away, before the game gets a chance to read (and lock) the body.
            const copy = info.withBody ? res.clone() : null;
            let response = { kind: "skipped", data: null };
            let request = { kind: "skipped", data: null };
            if (copy) {
              request = await info.req;
              response = { kind: "bytes", data: await copy.arrayBuffer() };
            }
            if (size(request) > MAX_BODY) request.data = null, request.kind = "too-big";
            if (size(response) > MAX_BODY) response.data = null, response.kind = "too-big";
            post({
              via: "fetch", method: info.method, url: info.url, status: res.status,
              requestContentType: info.ct, responseContentType: res.headers.get("content-type") || "",
              started: info.started, ms: Date.now() - info.started, request, response,
            });
          } catch {}
        }).catch(() => {});
      }
      try {
        const url = abs(input instanceof Request ? input.url : input);
        if (SWAP_RE.test(url)) {
          return p.then(async (res) => {
            try {
              const text = await res.clone().text();
              const swapped = await askSwap(text);
              if (swapped != null) {
                return new Response(swapped, { status: res.status, statusText: res.statusText, headers: res.headers });
              }
            } catch {}
            return res;
          });
        }
      } catch {}
      return p;
    };
  }
})();
