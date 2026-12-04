/* CVAT Taka Note Checker – content script
 * Reads the current job's annotations from CVAT's own REST API (using your logged-in session)
 * and shows a summary for the frame you are on.
 * Note: the API returns SAVED annotations. Press Ctrl+S in CVAT; the panel refreshes automatically after saving.
 */
(() => {
  "use strict";
  const VERSION = "1.0.4"; // keep in sync with manifest.json
  if (window.__tncLoaded) return; window.__tncLoaded = true;

  // ---------- rules (edit here if your conventions change) ----------
  const RE_AMOUNT = /(?<![0-9])(\d+)\s*(?:tk|taka)(?![a-z])/gi;
  const RE_NOTE = /^note_(\d+)$/i;
  const RE_NUM = /^num_(\d+)$/i;
  const RE_TEXT = /^text_num_(\d+)$/i;
  const MAX_NUM_PER_NOTE = 3, MAX_TEXT_PER_NOTE = 1;
  const ATTR_ORDER = ["visibility", "side", "series", "truncated", "uncertain"];
  const FLAG_ATTRS = ["uncertain", "truncated"]; // highlighted when "true"
  const TOGGLE_KEY = { alt: true, shift: true, code: "KeyQ" }; // Alt+Shift+Q shows/hides the panel

  // ---------- state ----------
  let job = null;          // {id, taskId, start, stop, frames[], labels Map, attrNames Map, shapesByFrame Map}
  let loadingJobId = null, lastFrame = null, loadedAt = null, errorMsg = "", errJobId = null;
  let panel, body, dot, title;

  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // ---------- CVAT API ----------
  // CVAT (or a proxy/firewall in front of it) can answer 406 to some requests.
  // Try headers like CVAT's own web app first, then a few alternatives.
  const ACCEPTS = [
    null,                                          // plain fetch, exactly like the browser console (works on your server)
    "application/json, text/plain, */*",
    "application/vnd.cvat+json, application/json;q=0.9, */*;q=0.8",
  ];
  let goodAccept = undefined;
  const cookie = n => (document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")) || [])[1];
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function api(path) {
    const order = goodAccept !== undefined ? [goodAccept, ...ACCEPTS.filter(a => a !== goodAccept)] : ACCEPTS;
    let last;
    for (const acc of order) {
      const headers = {};
      if (acc) headers.Accept = acc;
      let res = await fetch(path, acc ? { headers } : undefined);
      for (let i = 0; res.status === 202 && i < 10; i++) { await sleep(1000); res = await fetch(path, acc ? { headers } : undefined); }
      const text = await res.text();
      if (res.ok) {
        try { const data = JSON.parse(text); goodAccept = acc; return data; }
        catch (e) { last = `${res.status} non-JSON reply on ${path}: ${snippet(text)}`; continue; }
      }
      last = `${res.status} on ${path}` + (text ? ` — server said: ${snippet(text)}` : "");
      if (res.status !== 406 && res.status !== 415) break;
      await sleep(250);
    }
    throw new Error(last);
  }
  function snippet(t) {
    return t.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ").trim().slice(0, 180);
  }
  const rel = u => { const x = new URL(u, location.origin); return x.pathname + x.search; };
  async function apiAll(path) {
    let out = [], url = path;
    while (url) {
      const d = await api(url);
      if (Array.isArray(d)) return out.concat(d);
      out = out.concat(d.results || []);
      url = d.next ? rel(d.next) : null;
    }
    return out;
  }
  // Labels: try several sources, since some servers refuse one of them
  async function loadLabels(id, info) {
    const tid = info.task_id, errors = [];
    const org = (() => { try { return localStorage.getItem("currentOrganization") || ""; } catch (e) { return ""; } })();
    const tries = [];
    if (info.labels && info.labels.url) tries.push(() => apiAll(rel(info.labels.url)));
    tries.push(() => apiAll(`/api/labels?job_id=${id}`));
    if (tid) tries.push(() => apiAll(`/api/labels?task_id=${tid}`));
    if (org) tries.push(() => apiAll(`/api/labels?job_id=${id}&org=${encodeURIComponent(org)}`));
    if (tid) tries.push(async () => {
      const t = await api(`/api/tasks/${tid}`);
      if (Array.isArray(t.labels)) return t.labels;
      if (t.project_id) { const pr = await api(`/api/projects/${t.project_id}`); if (Array.isArray(pr.labels)) return pr.labels;
                          return apiAll(`/api/labels?project_id=${t.project_id}`); }
      throw new Error("task has no inline labels");
    });
    for (const t of tries) {
      try { const l = await t(); if (l && l.length) return l; errors.push("empty list"); }
      catch (e) { errors.push(e.message); }
    }
    throw new Error("could not load labels. " + errors[0]);
  }

  function jobIdFromUrl() {
    const m = location.pathname.match(/\/jobs\/(\d+)/);
    return m ? +m[1] : null;
  }

  function currentFrame() {
    // CVAT's frame number box in the top player bar
    const inp = document.querySelector(".cvat-player-frame-selector input, .cvat-player-frame-selector .ant-input-number-input");
    if (inp && inp.value !== "" && !isNaN(+inp.value)) return +inp.value;
    const q = new URLSearchParams(location.search).get("frame");
    return q !== null ? +q : null;
  }

  async function loadJob(id) {
    loadingJobId = id; errorMsg = ""; errJobId = null; render();
    try {
      // one request at a time (some firewalls reject parallel bursts)
      const info = await api(`/api/jobs/${id}`);
      const meta = await api(`/api/jobs/${id}/data/meta`);
      const labels = await loadLabels(id, info);
      const ann = await api(`/api/jobs/${id}/annotations`);
      if (loadingJobId !== id) return;
      const labelMap = new Map(), attrNames = new Map();
      for (const l of labels) {
        labelMap.set(l.id, l.name);
        for (const a of l.attributes || []) attrNames.set(a.id, a.name);
        for (const sl of l.sublabels || []) { labelMap.set(sl.id, sl.name); for (const a of sl.attributes || []) attrNames.set(a.id, a.name); }
      }
      const start = meta.start_frame ?? info.start_frame ?? 0, stop = meta.stop_frame ?? info.stop_frame ?? 0;
      const shapesByFrame = new Map();
      const push = (f, o) => { if (!shapesByFrame.has(f)) shapesByFrame.set(f, []); shapesByFrame.get(f).push(o); };
      const toAttrs = list => Object.fromEntries((list || []).map(a => [attrNames.get(a.spec_id) || `attr_${a.spec_id}`, String(a.value)]));

      for (const s of ann.shapes || []) push(s.frame, { label: labelMap.get(s.label_id) || `#${s.label_id}`, source: s.source || "", attrs: toAttrs(s.attributes) });
      for (const t of ann.tags || []) push(t.frame, { label: labelMap.get(t.label_id) || `#${t.label_id}`, source: t.source || "", attrs: toAttrs(t.attributes) });
      // tracks: expand to every frame where the track is visible
      for (const t of ann.tracks || []) {
        const keys = (t.shapes || []).slice().sort((a, b) => a.frame - b.frame);
        for (let i = 0; i < keys.length; i++) {
          if (keys[i].outside) continue;
          const end = i + 1 < keys.length ? keys[i + 1].frame - 1 : stop;
          for (let f = keys[i].frame; f <= end; f++)
            push(f, { label: labelMap.get(t.label_id) || `#${t.label_id}`, source: t.source || "",
                      attrs: { ...toAttrs(t.attributes), ...toAttrs(keys[i].attributes) } });
        }
      }
      job = { id, taskId: info.task_id, start, stop, frames: meta.frames || [], included: meta.included_frames || null, shapesByFrame };
      loadedAt = new Date();
    } catch (e) {
      if (loadingJobId === id) { job = null; errJobId = id; errorMsg = e.message || String(e); }
    } finally {
      if (loadingJobId === id) loadingJobId = null;
      lastFrame = null; render();
    }
  }

  function frameName(f) {
    if (!job) return "";
    const fr = job.frames;
    let idx = f - job.start;
    if (job.included) idx = job.included.indexOf(f);
    else if (fr.length !== job.stop - job.start + 1 && f < fr.length) idx = f;
    return fr[idx]?.name || "";
  }

  // ---------- analysis ----------
  function analyse(f) {
    const objs = job.shapesByFrame.get(f) || [];
    const notes = [], nums = new Map(), texts = new Map(), noteCount = new Map();
    for (const o of objs) {
      let m;
      if ((m = o.label.match(RE_NOTE))) { notes.push({ ...o, value: +m[1] }); noteCount.set(+m[1], (noteCount.get(+m[1]) || 0) + 1); }
      else if ((m = o.label.match(RE_TEXT))) texts.set(+m[1], (texts.get(+m[1]) || 0) + 1);
      else if ((m = o.label.match(RE_NUM))) nums.set(+m[1], (nums.get(+m[1]) || 0) + 1);
    }
    notes.sort((a, b) => b.value - a.value);
    const name = frameName(f), base = name.split("/").pop();
    const found = [...base.matchAll(RE_AMOUNT)], last = found[found.length - 1];
    const expected = last ? +last[1] : null;
    const total = notes.reduce((s, n) => s + n.value, 0);
    const warnings = [];
    for (const [map, prefix, per] of [[nums, "num_", MAX_NUM_PER_NOTE], [texts, "text_num_", MAX_TEXT_PER_NOTE]])
      for (const [v, c] of [...map].sort((a, b) => b[0] - a[0])) {
        const n = noteCount.get(v) || 0;
        if (!n) warnings.push(`${prefix}${v} without note_${v}`);
        else if (c > per * n) warnings.push(`${prefix}${v} ×${c} (max ${per * n})`);
      }
    const status = expected === null ? "NA" : total === expected && notes.length ? "OK" : "BAD";
    return { name, base, last, expected, total, notes, nums, texts, noteCount, warnings, status };
  }

  function issueFrames() {
    if (!job) return [];
    const out = [];
    for (let f = job.start; f <= job.stop; f++) {
      if (job.included && !job.included.includes(f)) continue;
      const a = analyse(f);
      if (a.status === "BAD" || a.warnings.length) out.push(f);
    }
    return out;
  }

  // ---------- UI ----------
  function buildPanel() {
    panel = document.createElement("div");
    panel.id = "tnc-panel";
    panel.innerHTML = `<div class="tnc-head"><span class="tnc-dot"></span><span class="tnc-title">Note check</span><span class="tnc-ver" title="Extension version">v${VERSION}</span>
        <button class="tnc-hbtn" data-a="refresh" title="Reload saved annotations">↻</button>
        <button class="tnc-hbtn" data-a="min" title="Minimise (Alt+Shift+Q hides)">–</button></div>
      <div class="tnc-body"></div>`;
    document.body.appendChild(panel);
    body = panel.querySelector(".tnc-body"); dot = panel.querySelector(".tnc-dot"); title = panel.querySelector(".tnc-title");
    try {
      const st = JSON.parse(localStorage.getItem("tnc-panel") || "{}");
      if (st.top) { panel.style.top = st.top; panel.style.left = st.left; panel.style.right = "auto"; }
      if (st.min) panel.classList.add("min");
      if (st.hidden) panel.style.display = "none";
    } catch (e) {}

    panel.querySelector('[data-a="refresh"]').onclick = e => { e.stopPropagation(); const id = jobIdFromUrl(); if (id) loadJob(id); };
    panel.querySelector('[data-a="min"]').onclick = e => { e.stopPropagation(); panel.classList.toggle("min"); saveUi(); };
    body.addEventListener("click", e => {
      const b = e.target.closest("[data-go]"); if (b) goToFrame(+b.dataset.go);
    });
    // drag
    const head = panel.querySelector(".tnc-head");
    head.addEventListener("mousedown", e => {
      if (e.target.closest("button")) return;
      const r = panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const mv = ev => { panel.style.left = Math.max(0, ev.clientX - dx) + "px"; panel.style.top = Math.max(0, ev.clientY - dy) + "px"; panel.style.right = "auto"; };
      const up = () => { removeEventListener("mousemove", mv); removeEventListener("mouseup", up); saveUi(); };
      addEventListener("mousemove", mv); addEventListener("mouseup", up);
    });
    // keep CVAT hotkeys from firing while interacting with the panel
    ["keydown", "keyup", "wheel"].forEach(t => panel.addEventListener(t, e => e.stopPropagation()));
  }
  function saveUi() {
    try { localStorage.setItem("tnc-panel", JSON.stringify({ top: panel.style.top, left: panel.style.left, min: panel.classList.contains("min"), hidden: panel.style.display === "none" })); } catch (e) {}
  }

  function countBy(list, fn) {
    const m = new Map();
    for (const x of list) { const k = fn(x); if (k === undefined || k === "") continue; m.set(k, (m.get(k) || 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  }
  const isFlag = (k, v) => FLAG_ATTRS.includes(String(k).toLowerCase()) && String(v).toLowerCase() === "true";

  function render() {
    if (!panel) return;
    const jid = jobIdFromUrl();
    if (!jid) { panel.style.visibility = "hidden"; return; }
    panel.style.visibility = "visible";
    if (loadingJobId) { title.textContent = "Note check · loading…"; dot.className = "tnc-dot"; body.innerHTML = `<div class="tnc-foot">Loading job ${loadingJobId} annotations…</div>`; return; }
    if (errorMsg) { title.textContent = "Note check"; dot.className = "tnc-dot bad"; body.innerHTML = `<div class="tnc-err">Couldn't load annotations: ${esc(errorMsg)}</div><div class="tnc-foot">Extension v${VERSION}</div>`; return; }
    if (!job) return;
    const f = currentFrame();
    if (f === null) { body.innerHTML = `<div class="tnc-foot">Waiting for the frame number…</div>`; return; }
    const a = analyse(f);
    const hasIssue = a.status === "BAD" || a.warnings.length;
    dot.className = "tnc-dot " + (a.status === "BAD" ? "bad" : a.warnings.length ? "warn" : a.status === "OK" ? "ok" : "");
    title.textContent = `Note check · frame ${f}` + (panel.classList.contains("min") ? (a.status === "OK" && !a.warnings.length ? " ✓" : hasIssue ? " ✗" : "") : "");

    let nameHtml = esc(a.base);
    if (a.last) nameHtml = esc(a.base.slice(0, a.last.index)) + "<mark>" + esc(a.last[0]) + "</mark>" + esc(a.base.slice(a.last.index + a.last[0].length));
    const breakdown = [...a.noteCount].sort((x, y) => y[0] - x[0]).map(([v, c]) => c > 1 ? `${v}×${c}` : `${v}`).join(" + ") || "no notes";
    const totalBox = a.expected === null
      ? `<div class="tnc-total na"><span class="eq">No amount in file name · notes = ${esc(breakdown)} = ${a.total}</span></div>`
      : `<div class="tnc-total ${a.status === "OK" ? "ok" : "bad"}"><b>${a.status === "OK" ? "✓" : "✗"}</b>
           <span class="eq">${esc(breakdown)} = ${a.total}</span><span>name says <b>${a.expected}</b></span></div>`;

    const keys = [...new Set(a.notes.flatMap(n => Object.keys(n.attrs)))].sort((x, y) => {
      const ix = ATTR_ORDER.indexOf(x.toLowerCase()), iy = ATTR_ORDER.indexOf(y.toLowerCase());
      return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || x.localeCompare(y);
    });
    const chips = keys.map(k => {
      const c = countBy(a.notes, n => n.attrs[k]);
      return c.length ? `<div class="tnc-grp"><div class="h">${esc(k)}</div>${c.map(([v, n]) => `<span class="tnc-chip ${isFlag(k, v) ? "flag" : ""}">${esc(v)}<b>${n}</b></span>`).join("")}</div>` : "";
    }).join("");
    const short = k => ({ visibility: "vis", truncated: "trunc", uncertain: "unc" }[k.toLowerCase()] || k);
    const rows = a.notes.map((n, i) => {
      const per = a.noteCount.get(n.value);
      const nn = a.nums.get(n.value) || 0, tt = a.texts.get(n.value) || 0;
      return `<tr><td class="n">${i + 1}</td><td><b>${esc(n.label)}</b></td>
        ${keys.map(k => `<td class="${isFlag(k, n.attrs[k]) ? "flag" : ""}">${esc(n.attrs[k] ?? "–")}</td>`).join("")}
        <td class="n ${nn > MAX_NUM_PER_NOTE * per ? "over" : ""}">${nn}</td><td class="n ${tt > MAX_TEXT_PER_NOTE * per ? "over" : ""}">${tt}</td></tr>`;
    }).join("");

    const issues = issueFrames();
    const prev = [...issues].reverse().find(x => x < f), next = issues.find(x => x > f);

    body.innerHTML = `
      <div class="tnc-name" title="${esc(a.name)}">${nameHtml || "(file name unknown)"}</div>
      ${totalBox}
      ${a.warnings.length ? `<div class="tnc-warn">${a.warnings.map(w => `<div>${esc(w)}</div>`).join("")}</div>` : ""}
      ${a.notes.length ? `<div class="tnc-chips">${chips}</div>
        <table class="tnc-tbl"><thead><tr><th>#</th><th>Label</th>${keys.map(k => `<th title="${esc(k)}">${esc(short(k))}</th>`).join("")}<th>num</th><th>text</th></tr></thead>
        <tbody>${rows}</tbody></table>` : ""}
      <div class="tnc-job">Job issues: <b>${issues.length}</b>
        <button class="tnc-btn" ${prev === undefined ? "disabled" : `data-go="${prev}"`}>◀ prev</button>
        <button class="tnc-btn" ${next === undefined ? "disabled" : `data-go="${next}"`}>next ▶</button></div>
      <div class="tnc-foot">Saved data from ${loadedAt ? loadedAt.toLocaleTimeString() : "–"} · refreshes after Ctrl+S · Alt+Shift+Q hide/show</div>`;
  }

  function goToFrame(f) {
    const inp = document.querySelector(".cvat-player-frame-selector input, .cvat-player-frame-selector .ant-input-number-input");
    if (inp) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      inp.focus(); setter.call(inp, String(f));
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
      inp.blur();
    }
    // fallback: if CVAT didn't move, navigate via URL
    setTimeout(() => {
      if (currentFrame() !== f) {
        const u = new URL(location.href); u.searchParams.set("frame", f); location.href = u.toString();
      }
    }, 900);
  }

  // ---------- wiring ----------
  function tick() {
    const jid = jobIdFromUrl();
    if (jid && (!job || job.id !== jid) && loadingJobId !== jid && errJobId !== jid) loadJob(jid);
    if (!jid) { job = null; errorMsg = ""; errJobId = null; }
    const f = currentFrame();
    if (f !== lastFrame) { lastFrame = f; render(); }
  }

  // reload after saving (Ctrl+S or the Save button)
  let saveTimer;
  const scheduleReload = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { const id = jobIdFromUrl(); if (id) loadJob(id); }, 2000); };
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") scheduleReload();
    if (e.altKey === TOGGLE_KEY.alt && e.shiftKey === TOGGLE_KEY.shift && e.code === TOGGLE_KEY.code && panel) {
      panel.style.display = panel.style.display === "none" ? "" : "none"; saveUi();
    }
  }, true);
  document.addEventListener("click", e => {
    if (e.target.closest(".cvat-annotation-header-save-button, [class*='save-button']")) scheduleReload();
  }, true);

  buildPanel();
  setInterval(tick, 400);
  tick();
})();
