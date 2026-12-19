"use strict";
const $ = (id) => document.getElementById(id),
  q = (s, r = document) => r.querySelector(s),
  qa = (s, r = document) => Array.from(r.querySelectorAll(s));
const ic = (n) =>
    `<svg class="ic" aria-hidden="true" viewBox="0 0 24 24">${icons[n] || ""}</svg>`,
  esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (k) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[k],
    );
const clamp = (n, l, h) => Math.max(l, Math.min(n, h)),
  delay = (ms) => new Promise((r) => setTimeout(r, ms)),
  fmt = (n) => String(n).padStart(2, "0"),
  time = (s) => fmt(Math.floor(s / 60)) + ":" + fmt(Math.floor(s % 60));
const bytes = (s) => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const str = atob(s),
    out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
  return out;
};
const click = (id, fn) => ($(id).onclick = fn),
  btn = (n, tip, attr = "") =>
    `<button class="icon flat" title="${tip}" aria-label="${tip}" ${attr}>${ic(n)}</button>`;
qa("[data-i]").forEach((e) => (e.outerHTML = ic(e.dataset.i)));
qa("button[title]").forEach((e) => e.setAttribute("aria-label", e.title));
const typeOptions = {
  size: { name: "编辑字号", min: 14, max: 30, step: 1, nudge: 1, initial: 18 },
  lead: {
    name: "编辑行距",
    min: 1.3,
    max: 2.4,
    step: 0.01,
    nudge: 0.05,
    initial: 1.9,
  },
  showSize: {
    name: "演讲字号",
    min: 16,
    max: 46,
    step: 1,
    nudge: 1,
    initial: 26,
  },
};
// Strokes keep their own colour, including those loaded from older projects.
const inkPalette = [
  ["珊瑚", "#d86c66"],
  ["琥珀", "#c58735"],
  ["雾蓝", "#5c83c8"],
  ["松绿", "#479581"],
  ["石墨", "#495567"],
  ["藤紫", "#9076bc"],
];
let prefs = {
    theme: "light",
    showDark: true,
    remember: true,
    stage: 54,
  },
  meta,
  pdf = null,
  file = null,
  activeSession = 0,
  loading = false,
  show = false,
  preview = true,
  zoom = 1,
  tool = "pointer",
  color = inkPalette[0][1],
  laser = null,
  saveTimer,
  toastId;
const storage = {
  get(k) {
    try {
      return JSON.parse(localStorage.getItem("folio." + k));
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("folio." + k, JSON.stringify(v));
    } catch {}
  },
};
Object.assign(prefs, storage.get("prefs") || {});
for (const [key, spec] of Object.entries(typeOptions)) {
  const value = Number.isFinite(prefs[key]) ? prefs[key] : spec.initial;
  prefs[key] = clamp(
    Number(value.toFixed(key === "lead" ? 2 : 0)),
    spec.min,
    spec.max,
  );
}
const media = matchMedia("(prefers-color-scheme: dark)");
function apply() {
  const b = document.body;
  b.dataset.theme =
    prefs.theme === "auto" ? (media.matches ? "dark" : "light") : prefs.theme;
  for (let k of ["size", "showSize", "lead", "side", "stage"])
    if (prefs[k])
      b.style.setProperty(
        "--" + (k === "stage" ? "sleft" : k),
        prefs[k] + (k === "lead" ? "" : k === "stage" ? "%" : "px"),
      );
  $("presenter").classList.toggle("night", prefs.showDark);
  storage.set("prefs", prefs);
}
media.onchange = apply;
apply();
function toast(msg, ms = 2600) {
  let t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastId);
  toastId = setTimeout(() => (t.hidden = true), ms);
}
function closeMenu() {
  const anchor = $("menu").anchor;
  if (anchor) {
    anchor.classList.remove("open");
    if (anchor.hasAttribute("aria-expanded")) anchor.setAttribute("aria-expanded", "false");
  }
  $("menu").anchor = null;
  $("menu").hidden = true;
}
function menu(anchor, items) {
  let m = $("menu");
  if (m.anchor === anchor) return closeMenu();
  closeMenu();
  m.innerHTML = "";
  m.classList.toggle("night", show && prefs.showDark);
  m.classList.toggle("ink-menu", anchor.classList.contains("clr"));
  for (let item of items) {
    if (!item) {
      m.insertAdjacentHTML("beforeend", "<hr>");
      continue;
    }
    if (typeof item === "string") {
      m.insertAdjacentHTML(
        "beforeend",
        '<div class="caption">' + esc(item) + "</div>",
      );
      continue;
    }
    let [i, label, fn, disable, cls = ""] = item,
      b = document.createElement("button");
    b.className = "flat " + cls;
    b.innerHTML = ic(i) + "<span>" + esc(label) + "</span>";
    b.disabled = !!disable;
    b.onclick = () => {
      closeMenu();
      fn();
    };
    m.append(b);
  }
  m.anchor = anchor;
  anchor.classList.add("open");
  if (anchor.hasAttribute("aria-expanded")) anchor.setAttribute("aria-expanded", "true");
  m.hidden = false;
  let r = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight;
  m.style.left =
    clamp(
      r.left > innerWidth * 0.5 ? r.right - w : r.left,
      8,
      innerWidth - w - 8,
    ) + "px";
  m.style.top =
    clamp(
      r.bottom + h + 8 < innerHeight ? r.bottom + 6 : r.top - h - 6,
      8,
      innerHeight - h - 8,
    ) + "px";
}
document.addEventListener("pointerdown", (e) => {
  let m = $("menu");
  if (!m.contains(e.target) && !m.anchor?.contains(e.target)) closeMenu();
});
function modal(title, html, actions = [], cls = "") {
  closeChoice();
  closeMenu();
  let m = $("modal");
  m.className = cls + (show && prefs.showDark ? " night" : "");
  q("h2", m).textContent = title;
  $("body").innerHTML = html;
  $("actions").innerHTML = "";
  for (let [text, fn, style = "soft"] of actions) {
    let b = document.createElement("button");
    b.className = style;
    b.textContent = text;
    b.onclick = fn || dismiss;
    $("actions").append(b);
  }
  if (!m.open) m.showModal();
  $("body").scrollTop = 0;
}
function dismiss() {
  closeChoice();
  if ($("modal").open) {
    if ($("modal").contains(document.activeElement))
      document.activeElement.blur();
    $("modal").close();
  }
  gridObserver?.disconnect();
  if (gridObserver) runThumbs();
}
click("close", dismiss);
$("modal").addEventListener("cancel", (e) => {
  e.preventDefault();
  if (openChoice) closeChoice();
  else dismiss();
});
$("modal").onpointerdown = (e) => {
  if (e.target === $("modal")) {
    let r = e.target.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      dismiss();
  }
};
const current = () => meta.pages[meta.page - 1],
  pos = () => meta.order.indexOf(meta.page),
  visible = () => meta.order.filter((id) => !meta.pages[id - 1].hidden),
  title = (id) => meta.pages[id - 1]?.title || "第 " + id + " 页";
const wordCount = (s) =>
  (
    s
      .replace(/<!--[\s\S]*?-->/g, "")
      .match(/[\u3400-\u9fff]|[a-z0-9]+(?:[.-][a-z0-9]+)*/gi) || []
  ).length;
const duration = (p) => p.duration || Math.ceil(wordCount(p.note) / 3.5);
let formulaReady;
function md(el, s) {
  el._source = s;
  if (!window.katex && /\$|\\\(|\\\[/.test(s)) {
    if (!formulaReady)
      formulaReady = new Promise((resolve, reject) => {
        const style = document.createElement("link");
        style.rel = "stylesheet";
        style.href = "./engine/formula.css";
        document.head.append(style);
        const script = document.createElement("script");
        script.src = "./engine/formula.js";
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
    formulaReady
      .then(() => {
        if (el._source === s && window.katex) md(el, s);
      })
      .catch(() => {});
  }
  if (!s.trim()) {
    el.innerHTML =
      '<span class="dim">' +
      (show ? "本页暂无备注" : "点击此处，写下这一页的讲稿…") +
      "</span>";
    return;
  }
  let math = [];
  let v = s.replace(
    /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)|(?<!\\)\$[^\n$]+?\$/g,
    (m) => {
      math.push(m);
      return "FOLIOMATH" + (math.length - 1) + "END";
    },
  );
  let safe = DOMPurify.sanitize(marked.parse(v, { breaks: true }), {
    ALLOWED_TAGS: [
      "p",
      "b",
      "strong",
      "em",
      "i",
      "del",
      "code",
      "pre",
      "li",
      "ul",
      "ol",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "table",
      "th",
      "td",
      "tr",
      "thead",
      "tbody",
      "hr",
      "br",
      "blockquote",
      "mark",
      "sup",
      "sub",
      "u",
    ],
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  el.innerHTML = safe.replace(/FOLIOMATH(\d+)END/g, (all, i) => {
    let m = math[i];
    if (!m) return all;
    let wide = m.startsWith("$$") || m.startsWith("\\["),
      n = wide || m.startsWith("\\(") ? 2 : 1;
    if (!window.katex) return esc(m);
    try {
      return katex.renderToString(m.slice(n, -n), {
        displayMode: wide,
        throwOnError: false,
        strict: false,
        trust: false,
        maxSize: 25,
        maxExpand: 400,
      });
    } catch {
      return esc(m);
    }
  });
}
let dbp = null;
function db() {
  return (dbp ??= new Promise((res, rej) => {
    let r = indexedDB.open("folio-desktop-v1", 1);
    r.onupgradeneeded = () => {
      for (let s of ["files", "docs"]) r.result.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
async function io(store, op, ...args) {
  let d = await db();
  return new Promise((res, rej) => {
    let tx = d.transaction(
        store,
        op.startsWith("get") ? "readonly" : "readwrite",
      ),
      r = tx.objectStore(store)[op](...args);
    tx.oncomplete = () => res(r.result);
    tx.onabort = tx.onerror = () => rej(tx.error);
  });
}
let revision = 0,
  storable = true;
function saved(v, ok) {
  $("saved").innerHTML = ok
    ? ic("circle-check")
    : v === "保存中…"
      ? ic("ellipsis")
      : esc(v);
  $("saved").title = ok ? "已保存至此浏览器" : v;
  $("saved").setAttribute("aria-label", v);
}
async function save() {
  clearTimeout(saveTimer);
  if (!prefs.remember || !meta || !storable) {
    saved("仅本次");
    return;
  }
  let m = meta,
    n = ++revision;
  try {
    m.when = Date.now();
    const record = { ...compact(), when: m.when };
    if (m.key === DEFAULT_DEMO) record.notesEdition = DEMO_NOTES_EDITION;
    await io("docs", "put", record, m.key);
    if (n === revision && m === meta) {
      // Distinguish a deliberate return to the old sample from a pre-upgrade launch.
      storage.set("last", m.key === "demo" ? "legacy-demo" : m.key);
      saved("已保存", true);
    }
  } catch {
    saved("请导出备份");
  }
}
function dirty() {
  revision++;
  saved(prefs.remember ? "保存中…" : "仅本次");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 260);
}
addEventListener("pagehide", () => {
  if (meta) save();
  closeAudience();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && meta) save();
});
const cache = new Map(),
  jobs = new Map(),
  thumbCache = new Map(),
  textJobs = new Map(),
  thumbnails = new Set();
let thumbnailObserver,
  gridObserver,
  renderNo = 0,
  baseImage,
  renderedID = 0,
  resTimer,
  docPromise;
const packSource = (s) =>
  URL.createObjectURL(new Blob([bytes(s)], { type: "text/javascript" }));
class PackedFile {
  async fetch({ filename, name }) {
    const path = name ? name + ".bcmap" : filename;
    if (!/^[a-zA-Z0-9_.-]+$/.test(path) || path.includes(".."))
      throw Error("Invalid filename");
    let data;
    if (fontData) data = bytes(fontData[path]);
    else {
      const r = await fetch("./engine/" + path);
      if (!r.ok) throw Error("Cannot load " + path);
      data = new Uint8Array(await r.arrayBuffer());
    }
    return name ? { cMapData: data, isCompressed: true } : data;
  }
}
async function lib() {
  if (!docPromise)
    docPromise = import(
      pdfModules ? packSource(pdfModules[0]) : "./engine/pdf.js"
    )
      .then((api) => {
        api.GlobalWorkerOptions.workerSrc = pdfModules
          ? packSource(pdfModules[1])
          : new URL("./engine/pdf.worker.js", location.href).href;
        return api;
      })
      .catch((e) => {
        docPromise = null;
        throw e;
      });
  return docPromise;
}
async function openPDF(f) {
  let mod = await lib(),
    task = mod.getDocument({
      data: new Uint8Array(await f.arrayBuffer()),
      useWorkerFetch: false,
      isEvalSupported: false,
      CMapReaderFactory: PackedFile,
      StandardFontDataFactory: PackedFile,
      WasmFactory: PackedFile,
    });
  task.onPassword = (cb) => {
    const pass = prompt("此 PDF 需要打开密码");
    cb(pass || new Error("已取消"));
  };
  return task.promise;
}
function pageText(id) {
  if (!id || !pdf || meta.pages[id - 1]?.loaded) return Promise.resolve();
  if (textJobs.has(id)) return textJobs.get(id);
  let m = meta,
    d = pdf;
  let job = (async () => {
    let pg = await d.getPage(id),
      v = pg.getViewport({ scale: 1 }),
      p = m.pages[id - 1];
    p.ratio = v.width / v.height;
    let items = (await pg.getTextContent()).items.filter(
      (x) => typeof x.str === "string",
    );
    let first = items.find((x) => x.str.trim()),
      t = "";
    if (first) {
      for (let x of items.slice(items.indexOf(first))) {
        if (
          x.str.trim() &&
          (Math.abs(x.transform[5] - first.transform[5]) >
            first.height * 0.45 ||
            x.height < first.height * 0.75)
        )
          break;
        t += x.str;
        if (x.hasEOL) break;
      }
    }
    p.title = t.trim().slice(0, 90) || "第 " + id + " 页";
    p.text = items
      .map((x) => x.str + (x.hasEOL ? "\n" : ""))
      .join("")
      .slice(0, 24000);
    p.loaded = true;
    if (m === meta && $("modal").open) {
      const label = q('.griditem[data-id="' + id + '"] > span');
      if (label) label.textContent = id + "　" + p.title;
    }
  })().catch(() => {});
  textJobs.set(id, job);
  return job;
}
function canvas(w, h) {
  let c = document.createElement("canvas");
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  return c;
}
function stamp(dst, src, maxW = Infinity) {
  if (!src || !src.width || !src.height) return;
  const w = Math.min(src.width, maxW),
    h = Math.round((w * src.height) / src.width);
  if (dst.width !== w) dst.width = w;
  if (dst.height !== h) dst.height = h;
  const ctx = dst.getContext("2d");
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(src, 0, 0, w, h);
  ctx.globalCompositeOperation = "source-over";
}
// Older .folio files contain the speaker's edits, but no copy of the sample artwork.
const DEFAULT_DEMO = "demo-orpheus";
const DEMO_NOTES_EDITION = 3;
const demoSets = new Map([
  [DEFAULT_DEMO, { pages: sample, images: sampleImages }],
  ["demo", { pages: legacySample, images: legacyImages }],
]);
const decodedSlides = new Map(),
  thumbWork = new Map();
const motion = matchMedia("(prefers-reduced-motion: reduce)");
function animateIn(el, offset = 5, x = 0, span = 225) {
  if (!el || motion.matches || el.hidden) return;
  el.getAnimations().forEach((a) => a.cancel());
  el.animate(
    [
      { opacity: 0.62, transform: `translate3d(${x}px,${offset}px,0)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: span, easing: "cubic-bezier(.18,.75,.2,1)" },
  );
}
async function drawPage(id, small = false, goal = 1920, job = null) {
  const d = pdf,
    p = meta.pages[id - 1];
  let ratio = p.ratio || 16 / 9,
    W = small ? 352 : goal;
  if (!d) {
    if (!decodedSlides.has(id)) {
      const im = new Image();
      im.src = demoSets.get(meta.sampleId).images[id - 1];
      decodedSlides.set(
        id,
        im.decode().then(() => im),
      );
    }
    const im = await decodedSlides.get(id);
    if (job?.cancelled) return null;
    const c = canvas(W, W / ratio);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    return c;
  }
  const pg = await d.getPage(id);
  if (job?.cancelled || pdf !== d) return null;
  const v = pg.getViewport({ scale: 1 });
  ratio = p.ratio = v.width / v.height;
  W = Math.min(W, Math.sqrt((small ? 260000 : 10000000) * ratio));
  const vp = pg.getViewport({ scale: W / v.width }),
    c = canvas(vp.width, vp.height);
  const task = pg.render({
    canvasContext: c.getContext("2d"),
    viewport: vp,
    annotationMode: 0,
  });
  if (job) job.task = task;
  await task.promise;
  if (job?.cancelled || pdf !== d) return null;
  return c;
}
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  let pixels = 0;
  for (const v of map.values()) pixels += v.width * v.height;
  let budget = map === cache ? 20000000 : 6000000;
  while (map.size > 1 && (map.size > limit || pixels > budget)) {
    const i = map.keys().next().value,
      c = map.get(i);
    map.delete(i);
    pixels -= c.width * c.height;
    if (map === cache && !thumbCache.has(i)) {
      const thumb = canvas(1, 1);
      stamp(thumb, c, 352);
      remember(thumbCache, i, thumb, 82);
    }
  }
  return value;
}
function staleJobs(keep = []) {
  for (const [key, job] of jobs) {
    if (keep.includes(job.id)) continue;
    jobs.delete(key);
    job.cancelled = true;
    job.task?.cancel();
  }
}
function imageFor(id, size = 1920) {
  if (!id) return Promise.resolve(null);
  let c = cache.get(id);
  if (c && c.request >= size) return Promise.resolve(remember(cache, id, c, 7));
  for (const job of jobs.values())
    if (job.id === id && job.size >= size) return job.promise;
  const k = id + "-" + size,
    m = meta,
    job = { id, size, cancelled: false };
  job.promise = drawPage(id, false, size, job)
    .then((img) => {
      if (!img || job.cancelled || meta !== m) return null;
      img.request = size;
      if (!cache.has(id) || cache.get(id).request <= size)
        remember(cache, id, img, 7);
      return img;
    })
    .catch((e) => {
      if (
        job.cancelled ||
        e.name === "RenderingCancelledException" ||
        m !== meta
      )
        return null;
      throw e;
    })
    .finally(() => {
      if (jobs.get(k) === job) {
        jobs.delete(k);
        runThumbs();
      }
    });
  jobs.set(k, job);
  return job.promise;
}
function stampThumb(el, im, id) {
  if (!el.parentElement || !im || !meta.pages[id - 1]) return;
  stamp(el, im, 352);
  drawInk(el, meta.pages[id - 1], false, false);
  el.parentElement.classList.remove("waiting");
}
function thumbWatch() {
  return new IntersectionObserver(
    (entries) => {
      for (const { target: el, isIntersecting } of entries) {
        if (!el.isConnected) continue;
        const id = Number(el.dataset.page);
        if (isIntersecting) {
          thumbnails.add(el);
          if (el.closest(".griditem")) pageText(id);
        } else {
          thumbnails.delete(el);
          el.parentElement.classList.add("waiting");
          if (el.width > 1) el.width = 1;
        }
      }
      runThumbs();
    },
    { rootMargin: "90px 180px" },
  );
}
// The visible canvases are subscribers. Reading a ready frame never waits for a PDF render slot.
function runThumbs() {
  const required = new Set();
  for (const el of thumbnails) {
    if (!el.isConnected || el.closest("dialog:not([open])")) {
      thumbnails.delete(el);
      continue;
    }
    if (!el.parentElement.classList.contains("waiting")) continue;
    const id = Number(el.dataset.page),
      im = cache.get(id) || thumbCache.get(id);
    if (im) stampThumb(el, im, id);
    else required.add(id);
  }
  for (const [id, job] of thumbWork) {
    if (!required.has(id)) {
      thumbWork.delete(id);
      job.cancelled = true;
      job.task?.cancel();
      clearTimeout(job.timer);
    }
  }
  const limit = [...thumbWork.values()].some(
    (j) => performance.now() - j.start >= 350,
  )
    ? 3
    : 2;
  const nearby = [...required].sort(
    (a, b) => Math.abs(a - meta.page) - Math.abs(b - meta.page),
  );
  for (const id of nearby) {
    if (thumbWork.size >= limit) break;
    if (thumbWork.has(id) || [...jobs.values()].some((j) => j.id === id))
      continue;
    const job = { id, start: performance.now(), cancelled: false },
      m = meta;
    thumbWork.set(id, job);
    job.timer = setTimeout(runThumbs, 400);
    drawPage(id, true, 352, job)
      .then((img) => {
        if (!img || job.cancelled || m !== meta) return;
        remember(thumbCache, id, img, 82);
        if (renderedID !== id && meta.page === id && baseImage === null)
          place(img);
      })
      .catch(() => {
        if (job.cancelled || m !== meta) return;
        for (const el of thumbnails)
          if (+el.dataset.page === id)
            el.parentElement.classList.remove("waiting");
      })
      .finally(() => {
        clearTimeout(job.timer);
        if (thumbWork.get(id) === job) {
          thumbWork.delete(id);
          runThumbs();
        }
      });
  }
}
let targetWidth = 1,
  resizeFrame = 0,
  moved = 0,
  quick = false,
  lastTurn = -Infinity;
function sizePaper() {
  if (!meta) return;
  const box = $(show ? "curbox" : "paperbox"),
    p = $(show ? "showpaper" : "paper"),
    ratio = current().ratio || 16 / 9;
  const bw = box.clientWidth,
    bh = box.clientHeight;
  if (!bw || !bh) return;
  const w = Math.max(1, Math.min(bw, bh * ratio)) * (show ? 1 : zoom);
  targetWidth = w;
  p.style.width = w + "px";
  p.style.height = w / ratio + "px";
  $("scale").textContent = Math.round(zoom * 100) + "%";
}
function resolution() {
  let wanted = targetWidth * Math.max(devicePixelRatio, 1.45);
  if (show)
    wanted = Math.max(
      wanted,
      1600,
      (audience?.innerWidth || 0) * (audience?.devicePixelRatio || 1),
    );
  return (
    [960, 1280, 1600, 1920, 2560, 3200, 3840].find((v) => v >= wanted) || 3840
  );
}
function place(c) {
  if (!c || (baseImage === c && renderedID === meta.page)) return;
  const initial = renderedID !== meta.page;
  baseImage = c;
  renderedID = meta.page;
  const paper = $(show ? "showpaper" : "paper");
  paper.classList.remove("pending");
  stamp(q("canvas", paper), c);
  sizePaper();
  refreshInk();
  if (initial && !show && moved && !quick) animateIn(paper, 0, moved * 5, 160);
  else if (initial && quick) paper.getAnimations().forEach((a) => a.cancel());
}
function nextID(dir = 1) {
  let a = meta.order,
    i = pos() + dir;
  while (i >= 0 && i < a.length) {
    if (!show || !meta.pages[a[i] - 1].hidden) return a[i];
    i += dir;
  }
}
function nextPreview(id, img) {
  if (!img) return;
  stamp($("nextImage"), img, 640);
  drawInk($("nextImage"), meta.pages[id - 1], false, false);
}
async function render() {
  const id = meta.page,
    n = ++renderNo;
  const next = nextID(),
    prev = nextID(-1);
  staleJobs([id, next, prev, route].filter(Boolean));
  sizePaper();
  const low = cache.get(id) || thumbCache.get(id),
    paper = $(show ? "showpaper" : "paper");
  if (low) place(low);
  else if (renderedID !== id) {
    renderedID = 0;
    baseImage = null;
    paper.classList.add("pending");
    // An in-flight page must never blank a frame the audience can still see.
    if (!moved)
      for (const c of qa("canvas", paper))
        c.getContext("2d").clearRect(0, 0, c.width, c.height);
  }
  if (show) {
    $("nextThumb").hidden = !next;
    $("nextNum").textContent = next ? "下一页 · " + next : "演讲结束";
    $("nextTitle").textContent = next ? title(next) : "已经是最后一页";
    $("nextTime").textContent =
      next && duration(meta.pages[next - 1])
        ? "约 " + duration(meta.pages[next - 1]) + " 秒"
        : "";
    $("nextImage").width = 1;
    if (next) nextPreview(next, cache.get(next) || thumbCache.get(next));
    pageText(next).then(() => {
      if (next && n === renderNo) $("nextTitle").textContent = title(next);
    });
  }
  pageText(id);
  try {
    const width = resolution(),
      out = await imageFor(id, width);
    if (n !== renderNo || !out) return;
    place(out);
    await delay(quick ? 115 : show ? 20 : 55);
    const near = moved < 0 && !show ? [prev, next] : [next, prev];
    for (const i of near) {
      if (n !== renderNo || route) return;
      if (!i) continue;
      const img = await imageFor(i, width);
      if (show && i === next && n === renderNo) nextPreview(i, img);
    }
  } catch (e) {
    if (n === renderNo && !baseImage) {
      paper.classList.remove("pending");
      for (const c of qa("canvas", paper))
        c.getContext("2d").clearRect(0, 0, c.width, c.height);
      toast("页面加载失败，请返回重试");
      console.warn(e);
    }
  }
}
function onSize() {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    sizePaper();
    clearTimeout(resTimer);
    resTimer = setTimeout(() => {
      if (
        meta &&
        !route &&
        baseImage &&
        resolution() > (baseImage.request || 0)
      )
        render();
    }, 180);
  });
}
const boxObserver = new ResizeObserver(onSize);
for (const id of ["paperbox", "curbox"]) boxObserver.observe($(id));

function emptyPage() {
  return {
    title: "",
    text: "",
    note: "",
    duration: 0,
    hidden: false,
    ink: [],
    ratio: 16 / 9,
  };
}
function fresh(d, f, key, sampleId) {
  let pages = d
    ? Array.from({ length: d.numPages }, emptyPage)
    : demoSets.get(sampleId).pages.map((p) => ({ ...emptyPage(), ...p }));
  return {
    key,
    sampleId: d ? undefined : sampleId,
    name: d ? f.name.replace(/\.pdf$/i, "") : pages[0].title,
    pages,
    order: pages.map((_, i) => i + 1),
    page: 1,
  };
}
async function launch(d = null, f = null, s = null, key = DEFAULT_DEMO, sampleId = key) {
  if (!d && (!demoSets.has(sampleId) || (s && s.pages?.length !== demoSets.get(sampleId).pages.length)))
    throw Error("无法匹配示例文稿");
  if (meta) await save();
  activeSession++;
  lastImport = null;
  let sn = activeSession;
  pdf?.destroy().catch(() => {});
  pdf = d;
  file = f;
  meta = fresh(d, f, key, sampleId);
  if (s && s.pages?.length === meta.pages.length) {
    let ids = new Set(meta.order);
    if (s.order?.length === ids.size && s.order.every((i) => ids.delete(i)))
      meta.order = s.order;
    meta.page = meta.order.includes(s.page) ? s.page : 1;
    // Once, upgrade untouched built-in narration. Keep imported snapshots and edits.
    const edition = s.notesEdition ?? 0;
    const upgrade = key === DEFAULT_DEMO && s.key === key && edition < DEMO_NOTES_EDITION;
    meta.pages.forEach((p, i) => {
      let old = s.pages[i];
      const prior = previousOrpheusNotes[i];
      const untouched = upgrade && (
        old?.note === orpheusNotes028[i] ||
        (edition < 2 && prior && (old?.note === prior ||
          old?.note === prior.replaceAll("俄耳普斯", "Orpheus")))
      );
      if (!untouched) p.note = String(old?.note ?? p.note);
      p.hidden = !!old?.hidden;
      p.duration = clamp(+old?.duration || 0, 0, 86400);
      p.ink = filterInk(old?.ink);
    });
    if (!visible().length) meta.pages[0].hidden = false;
  }
  baseImage = null;
  renderedID = 0;
  prvFrame = null;
  for (const job of thumbWork.values()) {
    job.cancelled = true;
    job.task?.cancel();
    clearTimeout(job.timer);
  }
  thumbWork.clear();
  decodedSlides.clear();
  staleJobs();
  cache.clear();
  jobs.clear();
  thumbCache.clear();
  textJobs.clear();
  thumbnails.clear();
  undo.clear();
  redo.clear();
  storable = true;
  if (prefs.remember && s && s.key === key) {
    const id = storage.get("position." + key);
    if (meta.order.includes(id)) meta.page = id;
  }
  work.classList.remove("zoomed");
  strip.scrollLeft = 0;
  $("filename").textContent = meta.name;
  $("sampleBadge").hidden = !!d;
  document.title = meta.name + " · Eliune";
  zoom = 1;
  setTool("pointer");
  list();
  go(meta.page, true);
  if (prefs.remember && f && s?.key !== key) {
    try {
      await io("files", "put", f, key);
    } catch {
      storable = false;
      toast("本地存储空间不足，请导出项目备份");
    }
  }
  await save();
  if (d)
    (async () => {
      for (let id of meta.order) {
        if (sn !== activeSession) return;
        while (performance.now() - lastTurn < 180 && sn === activeSession)
          await delay(120);
        if (sn !== activeSession) return;
        await pageText(id);
        await delay(30);
      }
    })();
}

function tile(id) {
  return `<div class="tile waiting" style="aspect-ratio:${meta.pages[id - 1].ratio}"><canvas data-page="${id}"></canvas>${meta.pages[id - 1].hidden ? '<span class="hiddenMark">' + ic("eye-off") + "</span>" : ""}</div>`;
}
let fromID;
function list() {
  thumbnailObserver?.disconnect();
  thumbnailObserver = thumbWatch();
  let root = $("list"),
    ids = meta.order;
  root.innerHTML =
    ids
      .map(
        (id) =>
          `<div tabindex="0" aria-label="第 ${id} 页" role="button" draggable="true" data-id="${id}" class="thumb ${id === meta.page ? "current" : ""} ${meta.pages[id - 1].hidden ? "off" : ""}"><span class="num">${id}</span>${tile(id)}<button class="soft icon more" title="页面选项">${ic("ellipsis")}</button></div>`,
      )
      .join("") || '<span class="dim blank">未找到相关页面</span>';
  for (let row of qa(".thumb", root)) {
    let id = +row.dataset.id,
      more = q(".more", row);
    thumbnailObserver.observe(q("canvas", row));
    row.onclick = (e) => {
      if (!more.contains(e.target)) {
        go(id);
      }
    };
    row.onkeydown = (e) => {
      if (e.key === "Enter" && e.target === row) {
        e.preventDefault();
        go(id);
      }
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      pageActions(more, id);
    };
    more.onclick = () => pageActions(more, id);
    row.ondragstart = (e) => {
      fromID = id;
      e.dataTransfer.setData("text/plain", String(id));
      e.dataTransfer.effectAllowed = "move";
      row.classList.add("drag");
    };
    row.ondragend = () => {
      fromID = null;
      qa(".into,.drag").forEach((el) => el.classList.remove("into", "drag"));
    };
    row.ondragover = (e) => {
      if (!fromID || id === fromID) return;
      e.preventDefault();
      row.classList.add("into");
      row.classList.toggle(
        "after",
        e.clientX > row.getBoundingClientRect().left + row.offsetWidth / 2,
      );
    };
    row.ondragleave = (e) => {
      if (!row.contains(e.relatedTarget)) row.classList.remove("into");
    };
    row.ondrop = (e) => {
      if (!fromID || fromID === id) return;
      e.preventDefault();
      let i =
          meta.order.indexOf(id) + (row.classList.contains("after") ? 1 : 0),
        j = meta.order.indexOf(fromID);
      move(fromID, i - (j < i ? 1 : 0));
      fromID = null;
    };
  }
}
function move(id, to) {
  meta.order.splice(meta.order.indexOf(id), 1);
  meta.order.splice(to, 0, id);
  list();
  go(meta.page);
  dirty();
}
function pageActions(el, id) {
  let p = meta.pages[id - 1],
    i = meta.order.indexOf(id);
  menu(el, [
    "原始第 " + id + " 页 · 顺序 " + (i + 1),
    [
      p.hidden ? "eye" : "eye-off",
      p.hidden ? "恢复放映" : "放映时隐藏",
      () => {
        p.hidden = !p.hidden;
        list();
        dirty();
      },
      !p.hidden && visible().length < 2,
    ],
    [
      "play",
      "从此页放映",
      () => {
        go(id);
        begin();
      },
      p.hidden,
    ],
    null,
    ["move-up", "上移一页", () => move(id, i - 1), !i],
    [
      "move-down",
      "下移一页",
      () => move(id, i + 1),
      i === meta.order.length - 1,
    ],
    [
      "list-restart",
      "恢复原始顺序",
      () => {
        meta.order.sort((a, b) => a - b);
        dirty();
        list();
        go(meta.page);
      },
    ],
    null,
    ["timer", "本页用时", () => editTime(id)],
  ]);
}
function go(id, reset = false) {
  if (!meta || !meta.order.includes(id)) return;
  const prev = meta.page;
  const nowTurn = performance.now();
  quick = !reset && nowTurn - lastTurn < 155;
  lastTurn = reset ? -Infinity : nowTurn;
  moved = reset ? 0 : Math.sign(meta.order.indexOf(id) - pos());
  if (stroke) inkChanged();
  meta.page = id;
  laser = null;
  updateLaser();
  if (prev !== id || reset) {
    if (show) {
      pageElapsed = lastSec;
      if (!$("liveNote").hidden)
        totalPlan = visible().reduce(
          (sum, i) => sum + duration(meta.pages[i - 1]),
          0,
        );
    }
    noteView(true);
    const note = $(show ? "reading" : "formatted");
    if (quick) note.getAnimations().forEach((a) => a.cancel());
    else if (moved) animateIn(note, 3, 0, 175);
    if (!show) $("paperbox").scrollTo(0, 0);
    render();
    if (prefs.remember) storage.set("position." + meta.key, id);
  }
  $("pageNo").value = id;
  $("total").textContent = "/  " + meta.order.length;
  $("back").disabled = pos() === 0;
  $("forward").disabled = pos() === meta.order.length - 1;
  const old = q(".thumb.current"),
    now = q('.thumb[data-id="' + id + '"]');
  if (old !== now) {
    old?.classList.remove("current");
    old?.removeAttribute("aria-current");
    now?.classList.add("current");
  }
  now?.setAttribute("aria-current", "page");
  stopFollow();
  if (!show) {
    revealPage(!reset && !quick);
    // Some compositors finish the last native scroll after a rapid key sequence.
    if (quick)
      stripFollow = setTimeout(() => {
        if (!show && meta.page === id) revealPage(false);
      }, 165);
  }
  if (show) {
    const ids = visible();
    $("showcount").textContent = ids.indexOf(id) + 1 + " / " + ids.length;
    $("showPrev").disabled = !nextID(-1);
    $("showNext").disabled = !nextID();
    q("#progress div").style.width =
      ((ids.indexOf(id) + 1) / ids.length) * 100 + "%";
    tick();
  }
  updateTools();
}
function step(dir) {
  let id = nextID(dir);
  if (id) go(id);
  else if (show && dir === 1) toast("已是最后一页 · Esc 结束放映");
}

function overview() {
  modal(
    show ? "选择要放映的页面" : "页面总览",
    `<div class="searchbar">${ic("search")}<input id="findSlide" type="search" aria-label="搜索页面" placeholder="搜索页码、标题、页面文字或讲稿">${show ? "<span>观众屏保持当前画面</span>" : ""}</div><div class="galleryitems"></div>`,
    [],
    meta.order.length <= 8 ? "gallery short" : "gallery",
  );
  let fill = () => {
    let key = $("findSlide").value.toLowerCase().trim();
    gridObserver?.disconnect();
    gridObserver = thumbWatch();
    let root = q(".galleryitems");
    root.scrollTop = 0;
    const exact = /^[0-9]+$/.test(key) && meta.order.includes(Number(key));
    root.innerHTML =
      meta.order
        .filter((id) => {
          let p = meta.pages[id - 1];
          return (
            (!show || !p.hidden) &&
            (!key ||
              (exact
                ? id === Number(key)
                : (p.text + p.title + p.note).toLowerCase().includes(key)))
          );
        })
        .map(
          (id) =>
            `<button class="griditem ${id === meta.page ? "current" : ""} ${meta.pages[id - 1].hidden ? "off" : ""}" data-id="${id}">${tile(id)}<span>${id}　${esc(meta.pages[id - 1].title || "")}</span></button>`,
        )
        .join("") || "未找到相关页面";
    qa("button", root).forEach((b) => {
      gridObserver.observe(q("canvas", b));
      b.onclick = () => {
        dismiss();
        go(+b.dataset.id);
      };
    });
  };
  const field = $("findSlide");
  field.oninput = fill;
  field.onkeydown = (e) => {
    if (e.isComposing || e.key !== "Enter") return;
    e.preventDefault();
    const matches = qa(".galleryitems button");
    if (matches.length === 1 || field.value.trim()) matches[0]?.click();
  };
  fill();
  field.focus({ preventScroll: true });
  const active = q(".griditem.current"),
    root = q(".galleryitems");
  if (active)
    root.scrollTop =
      active.offsetTop - (root.clientHeight - active.offsetHeight) / 2;
}
for (let id of ["back", "showPrev"]) click(id, () => step(-1));
for (let id of ["forward", "showNext", "nextThumb"]) click(id, () => step(1));
for (let id of ["grid", "showGrid"]) click(id, overview);
$("pageNo").onfocus = (e) => e.target.select();
$("pageNo").onchange = (e) => {
  let id = Number(e.target.value);
  go(id);
  e.target.value = meta.page;
};
$("pageNo").onkeydown = (e) => {
  if (e.key === "Enter") e.target.blur();
};

const work = $("workspace"),
  strip = $("list");
let restoreFocus = null;
function showStrip(on) {
  work.classList.toggle("noStrip", !on);
  $("sidebar").inert = !on;
  $("left").setAttribute("aria-pressed", String(on));
  if (on) requestAnimationFrame(() => revealPage(false));
}
function showNotes(on) {
  $("notes").hidden = $("noteSplit").hidden = !on;
  work.classList.toggle("noNotes", !on);
  $("right").setAttribute("aria-pressed", String(on));
  if (on) animateIn($("notes"), 0, 9);
}
function focusMode() {
  if (!restoreFocus) {
    restoreFocus = [!$("notes").hidden, !work.classList.contains("noStrip")];
    showNotes(false);
    showStrip(false);
  } else {
    showNotes(restoreFocus[0]);
    showStrip(restoreFocus[1]);
    restoreFocus = null;
  }
  $("focus").innerHTML = ic(restoreFocus ? "minimize" : "maximize");
  $("focus").title = restoreFocus ? "退出专注 (Esc)" : "专注看图 (F)";
  $("focus").classList.toggle("active", !!restoreFocus);
}
click("left", () => {
  if (restoreFocus) focusMode();
  showStrip(work.classList.contains("noStrip"));
});
click("right", () => {
  if (restoreFocus) focusMode();
  showNotes($("notes").hidden);
});
click("focus", focusMode);
click("rehearse", () => begin(true));
click("mark", () => setTool($("toolset").hidden ? "pen" : "pointer"));
let stripFollow;
function stopFollow() {
  clearTimeout(stripFollow);
}
strip.addEventListener("pointerdown", stopFollow);
strip.addEventListener("wheel", stopFollow, { passive: true });
function revealPage(smooth = true) {
  let el = q(".thumb.current");
  if (!el || work.classList.contains("noStrip")) return;
  let row = strip.getBoundingClientRect(),
    r = el.getBoundingClientRect();
  const offLeft = r.left < row.left + 6,
    offRight = r.right > row.right - 6;
  if (!offLeft && !offRight) {
    if (!smooth)
      strip.scrollTo({ left: strip.scrollLeft, behavior: "instant" });
    return;
  }
  const shift = (r.left + r.right - row.left - row.right) / 2;
  const easing =
    smooth && !motion.matches && Math.abs(shift) < row.width * 0.62;
  strip.scrollBy({ left: shift, behavior: easing ? "smooth" : "instant" });
}
strip.addEventListener(
  "wheel",
  (e) => {
    if (
      e.ctrlKey ||
      e.metaKey ||
      Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
      strip.scrollWidth <= strip.clientWidth
    )
      return;
    e.preventDefault();
    strip.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 22 : 1);
  },
  { passive: false },
);
strip.addEventListener("dragover", (e) => {
  if (!fromID) return;
  const r = strip.getBoundingClientRect();
  if (e.clientX < r.left + 50) strip.scrollLeft -= 15;
  if (e.clientX > r.right - 50) strip.scrollLeft += 15;
});
for (const [id, key] of [
  ["noteSplit", "side"],
  ["stageSplit", "stage"],
]) {
  let bar = $(id);
  bar.ondblclick = () => {
    if (key === "side") {
      delete prefs.side;
      document.body.style.removeProperty("--side");
    } else prefs.stage = 54;
    apply();
    sizePaper();
  };
  bar.onpointerdown = (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("dragging");
    document.body.style.userSelect = "none";
    let start = e.clientX,
      initial = $(key === "side" ? "notes" : "curbox").getBoundingClientRect()
        .width,
      total = bar.parentElement.clientWidth;
    if (key === "stage")
      total =
        bar.parentElement.getBoundingClientRect().width -
        2 * parseFloat(getComputedStyle(bar.parentElement).paddingLeft);
    let raf = 0;
    bar.onpointermove = (v) => {
      prefs[key] =
        key === "stage"
          ? clamp(((initial + v.clientX - start) / total) * 100, 33, 69)
          : clamp(
              initial + start - v.clientX,
              Math.min(298, innerWidth * 0.35),
              Math.min(innerWidth * 0.426, 720),
            );
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          document.body.style.setProperty(
            key === "side" ? "--side" : "--sleft",
            prefs[key] + (key === "side" ? "px" : "%"),
          );
        });
    };
    bar.onlostpointercapture = () => {
      bar.classList.remove("dragging");
      document.body.style.userSelect = "";
      bar.onpointermove = null;
      apply();
    };
  };
}
function magnify(n, clientX, clientY) {
  const box = $("paperbox"),
    rect = box.getBoundingClientRect(),
    paper = $("paper"),
    r = paper.getBoundingClientRect();
  let x = clientX ?? rect.left + rect.width / 2,
    y = clientY ?? rect.top + rect.height / 2;
  const px = (x - r.left) / r.width,
    py = (y - r.top) / r.height;
  zoom = clamp(Math.round(n * 100) / 100, 0.5, 3);
  work.classList.toggle("zoomed", zoom > 1);
  sizePaper();
  if (zoom > 1) {
    const a = paper.getBoundingClientRect();
    box.scrollBy({
      left: a.left + px * a.width - x,
      top: a.top + py * a.height - y,
      behavior: "instant",
    });
  } else box.scrollTo(0, 0);
  clearTimeout(resTimer);
  resTimer = setTimeout(() => {
    if (!show) render();
  }, 170);
}
click("scale", () => magnify(1));
click("minus", () => magnify(zoom - 0.1));
click("plus", () => magnify(zoom + 0.1));
let wheelSum = 0,
  wheelStamp = 0;
$("paperbox").addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      magnify(
        zoom * Math.exp(-0.004 * clamp(e.deltaY, -85, 85)),
        e.clientX,
        e.clientY,
      );
      return;
    }
    if (
      zoom > 1 ||
      show ||
      !$("menu").hidden ||
      !meta ||
      Math.abs(e.deltaY) > Math.abs(e.deltaX)
    )
      return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelStamp > 210) wheelSum = 0;
    wheelStamp = now;
    if (wheelSum === null) return;
    wheelSum += e.deltaX;
    if (Math.abs(wheelSum) > 65) {
      step(Math.sign(wheelSum));
      wheelSum = null;
    }
  },
  { passive: false },
);
function stats() {
  const p = current();
  $("duration").innerHTML =
    ic("clock-3") + (p.duration ? "" : "约 ") + duration(p) + " 秒";
  $("words").textContent = wordCount(p.note) + " 字";
}
function noteView(reset = false) {
  const s = current().note;
  if (show) {
    $("liveNote").hidden = true;
    $("reading").hidden = false;
    $("showEdit").innerHTML = ic("square-pen");
    md($("reading"), s);
    $("reading").scrollTop = 0;
    return;
  }
  if (reset) {
    preview = true;
    $("editor").value = s;
    $("editor").scrollTop = 0;
    $("formatted").scrollTop = 0;
  }
  $("formatted").hidden = !preview;
  $("editor").hidden = preview;
  $("format").hidden = preview;
  q(".note-actions").hidden = !preview;
  $("copyNote").disabled = !s.trim();
  $("preview").hidden = !preview;
  $("preview").innerHTML = ic("square-pen") + "编辑";
  if (preview) md($("formatted"), s);
  stats();
}
function edit(cursor) {
  if (!preview) return;
  let y = $("formatted").scrollTop;
  preview = false;
  noteView();
  const el = $("editor");
  el.focus({ preventScroll: true });
  if (Number.isInteger(cursor)) el.setSelectionRange(cursor, cursor);
  el.scrollTop = y;
}
function endEdit() {
  if (preview) return;
  const y = $("editor").scrollTop;
  preview = true;
  noteView();
  $("formatted").scrollTop = y;
}
click("preview", () => edit());
click("done", endEdit);
click("formatted", (e) => {
  const selection = window.getSelection();
  if (selection?.toString() && $("formatted").contains(selection.anchorNode))
    return;
  const r =
    document.caretPositionFromPoint?.(e.clientX, e.clientY) ||
    document.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = r?.offsetNode ?? r?.startContainer,
    offset = r?.offset ?? r?.startOffset;
  let target = current().note.length;
  if (
    node &&
    node.nodeType === Node.TEXT_NODE &&
    $("formatted").contains(node)
  ) {
    let src = current().note,
      walk = document.createTreeWalker($("formatted"), NodeFilter.SHOW_TEXT),
      start = 0,
      n;
    while ((n = walk.nextNode())) {
      const at = src.indexOf(n.textContent, start);
      if (n === node) {
        if (at >= 0) target = at + offset;
        break;
      }
      if (at >= 0) start = at + n.textContent.length;
    }
  }
  edit(target);
});
$("formatted").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.stopPropagation();
    e.preventDefault();
    edit();
  }
};
document.addEventListener("pointerdown", (e) => {
  if (
    !meta ||
    show ||
    preview ||
    $("modal").open ||
    $("menu").contains(e.target) ||
    $("notes").contains(e.target) ||
    e.target === $("noteSplit")
  )
    return;
  endEdit();
});

function onNote(ev) {
  current().note = ev.target.value;
  if (!show) stats();
  dirty();
}
$("editor").oninput = onNote;
$("liveNote").oninput = onNote;
const formats = [
  ["bold", "加粗", "**", "**"],
  ["italic", "斜体", "*", "*"],
  ["highlighter", "高亮", "<mark>", "</mark>"],
  null,
  ["list", "项目符号", "- ", ""],
  ["quote", "引用", "> ", ""],
  ["sigma", "行内公式", "$", "$"],
];
$("formatButtons").innerHTML = formats
  .map((f, i) => (f ? btn(f[0], f[1], `data-f="${i}"`) : '<i class="sep"></i>'))
  .join("");
function format(i) {
  let [, label, l, r] = formats[i],
    el = $("editor");
  let sel = preview ? getSelection()?.toString() : null;
  edit();
  if (sel && el.value.includes(sel)) {
    let x = el.value.indexOf(sel);
    el.setSelectionRange(x, x + sel.length);
  }
  let a = el.selectionStart,
    b = el.selectionEnd,
    s = el.value.slice(a, b) || label;
  if (!r && a && el.value[a - 1] !== "\n") l = "\n" + l;
  let v = l + s + r;
  if (!document.execCommand("insertText", false, v)) {
    el.setRangeText(v, a, b, "end");
    onNote({ target: el });
  }
  el.setSelectionRange(a + l.length, a + l.length + s.length);
}
qa("[data-f]").forEach((b) => {
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = () => format(+b.dataset.f);
});
function editTime(id) {
  let p = meta.pages[id - 1];
  modal(
    "第 " + id + " 页的计划用时",
    `<label class="setting"><span>计划用时</span><input id="seconds" type="number" min="0" max="86400" step="1" value="${p.duration}">秒</label><p>填 0 时按每分钟约 210 字估算。放映时只计入未隐藏的页面。</p>`,
    [
      ["取消"],
      [
        "保存",
        () => {
          if (!$("seconds").reportValidity()) return;
          p.duration = +$("seconds").value;
          stats();
          dirty();
          dismiss();
        },
        "dark",
      ],
    ],
  );
}
click("duration", () => editTime(meta.page));
function typeRow(key) {
  const { name, min, max, step } = typeOptions[key];
  return `<div class="type-row">
    <label for="${key}">${name}</label>
    <input type="range" id="${key}" min="${min}" max="${max}" step="${step}" value="${prefs[key]}">
    <div class="type-stepper">
      <button type="button" class="flat icon" aria-label="减小${name}">${ic("minus")}</button>
      <output for="${key}" aria-live="off"></output>
      <button type="button" class="flat icon" aria-label="增大${name}">${ic("plus")}</button>
    </div>
  </div>`;
}
function typeControls() {
  return `<section class="type-controls" aria-label="讲稿排版">
    <div class="type-sample">
      <div class="type-caption">
        <div class="type-switch" role="group" aria-label="预览模式">
          <button id="editSample" aria-pressed="true">${ic("pen-line")}编辑预览</button>
          <button id="showSample" aria-pressed="false">${ic("presentation")}演讲预览</button>
        </div>
        <span>${current().note.trim() ? "第 " + meta.page + " 页" : "示例讲稿"}</span>
      </div>
      <article id="typeSample" class="prose" tabindex="0" aria-label="讲稿效果"></article>
    </div>
    ${Object.keys(typeOptions).map(typeRow).join("")}
  </section>`;
}
function bindTypeControls() {
  const sample = $("typeSample");
  md(
    sample,
    current().note.trim() ||
      "**俄耳普斯**是色雷斯的歌手。他唱歌时，用一把金色的里拉琴伴奏。",
  );
  function sampleMode(speaking) {
    if (sample.classList.contains("speaking") === speaking) return;
    sample.classList.toggle("speaking", speaking);
    sample.scrollTop = 0;
    $("editSample").setAttribute("aria-pressed", String(!speaking));
    $("showSample").setAttribute("aria-pressed", String(speaking));
  }
  click("editSample", () => sampleMode(false));
  click("showSample", () => sampleMode(true));
  const resetters = [];
  for (const [key, spec] of Object.entries(typeOptions)) {
    const slider = $(key),
      stepper = slider.nextElementSibling;
    const [dec, inc] = qa("button", stepper),
      readout = q("output", stepper);
    const choose = () => sampleMode(key === "showSize");
    function update() {
      const value = slider.valueAsNumber;
      const label = value.toFixed(key === "lead" ? 2 : 0);
      slider.style.setProperty(
        "--amount",
        ((value - spec.min) / (spec.max - spec.min)) * 100 + "%",
      );
      slider.setAttribute(
        "aria-valuetext",
        label + (key === "lead" ? " 倍" : " 像素"),
      );
      readout.value = label;
      dec.disabled = value <= spec.min;
      inc.disabled = value >= spec.max;
      // During a drag the fixed preview is the only text that needs to reflow.
      sample.style.setProperty(
        "--" + key,
        label + (key === "lead" ? "" : "px"),
      );
    }
    function commit() {
      if (prefs[key] === slider.valueAsNumber) return;
      prefs[key] = slider.valueAsNumber;
      document.body.style.setProperty(
        "--" + key,
        prefs[key] + (key === "lead" ? "" : "px"),
      );
      storage.set("prefs", prefs);
    }
    slider.onfocus = choose;
    slider.onpointerdown = choose;
    slider.oninput = () => {
      choose();
      update();
    };
    slider.onchange = commit;
    slider.onblur = commit;
    for (const [button, delta] of [
      [dec, -1],
      [inc, 1],
    ]) {
      button.onclick = () => {
        choose();
        const count = Math.round(spec.nudge / spec.step);
        if (delta > 0) slider.stepUp(count);
        else slider.stepDown(count);
        update();
        commit();
      };
    }
    resetters.push(() => {
      slider.value = String(spec.initial);
      prefs[key] = spec.initial;
      update();
    });
    update();
  }
  return () => {
    for (const reset of resetters) reset();
    sample.scrollTop = 0;
    apply();
  };
}
function typography(more = false) {
  const general = `<label class="setting"><span>编辑界面</span><select id="theme"><option value="light">浅色</option><option value="dark">深色</option><option value="auto">跟随系统</option></select></label><label class="setting"><span>放映时使用深色界面</span><input id="showDark" type="checkbox"></label>`;
  const local = `<label class="setting"><span>在此浏览器保存课件与讲稿</span><input id="remember" type="checkbox"></label><p>关闭后，新修改仅在本次会话保留。清理浏览器或更换文件位置可能丢失记录，请定期导出项目。</p>`;
  modal(
    more ? "偏好设置" : "讲稿排版",
    (more ? general : "") + typeControls() + (more ? local : ""),
    [
      ...(more ? [["清空本地记录", clearDocs, "flat warn"]] : []),
      [more ? "重置排版" : "恢复默认", () => resetType(), "flat reset-type"],
      ["完成", dismiss, "dark"],
    ],
    more ? "type-panel preferences" : "type-panel",
  );
  const resetType = bindTypeControls();
  q(".reset-type", $("actions")).insertAdjacentHTML(
    "afterbegin",
    ic("rotate-ccw"),
  );
  if (!more) return;
  for (const el of qa('#body input[type="checkbox"],#body select')) {
    let k = el.id;
    if (el.type === "checkbox") el.checked = prefs[k];
    else el.value = prefs[k];
    el.oninput = async () => {
      prefs[k] = el.type === "checkbox" ? el.checked : el.value;
      apply();
      if (k === "remember") {
        if (el.checked && file) {
          try {
            await io("files", "put", file, meta.key);
            storable = true;
          } catch {
            storable = false;
          }
        }
        save();
      }
    };
  }
}
click("typo", () => typography());
click("options", (e) =>
  menu(e.currentTarget, [
    ["settings-2", "偏好设置", () => typography(true)],
    [
      prefs.theme === "dark" ? "sun" : "moon",
      document.body.dataset.theme === "dark" ? "切换浅色" : "切换深色",
      () => {
        prefs.theme = document.body.dataset.theme === "dark" ? "light" : "dark";
        apply();
      },
    ],
    ["circle-help", "帮助与快捷键", help],
    null,
    ["download", "下载离线版", offline],
  ]),
);

function download(data, name, type = "text/markdown;charset=utf-8") {
  let a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(Array.isArray(data) ? data : [data], { type }),
  );
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function markdown(ids = meta.pages.map((_, i) => i + 1)) {
  return (
    ids
      .map((id) => {
        let p = meta.pages[id - 1];
        return (
          "## 第" +
          id +
          "页" +
          (p.title ? "｜" + p.title.replace(/[\n\r]/g, " ") : "") +
          "\n\n" +
          (p.duration ? "<!-- duration: " + p.duration + " -->\n\n" : "") +
          p.note.trimEnd()
        );
      })
      .join("\n\n") + "\n"
  );
}
function exportNotes() {
  download(markdown(), meta.name + "_讲稿.md");
}
function compact() {
  return {
    key: meta.key,
    sampleId: meta.sampleId,
    name: meta.name,
    page: meta.page,
    order: meta.order,
    pages: meta.pages.map(({ note, duration, hidden, ink }) => ({
      note,
      duration,
      hidden,
      ink,
    })),
  };
}
function project() {
  const h = new TextEncoder().encode(
    JSON.stringify({ version: meta.sampleId === DEFAULT_DEMO ? 2 : 1, demo: !file, ...compact() }),
  );
  download(
    ["FOLIO1\n", String(h.byteLength).padStart(10, "0"), h, file || ""],
    meta.name + ".folio",
    "application/octet-stream",
  );
}
async function restore(f) {
  let head = await f.slice(0, 17).text();
  if (!/^FOLIO1\n\d{10}$/.test(head)) throw Error("项目格式不正确");
  let end = 17 + +head.slice(7);
  if (end > f.size) throw Error("项目不完整");
  let s = JSON.parse(await f.slice(17, end).text());
  if ((s.version !== 1 && !(s.version === 2 && s.demo)) ||
      !Array.isArray(s.pages) || !Array.isArray(s.order))
    throw Error("无法读取此版本项目");
  const sampleId = s.demo ? (s.sampleId ?? (s.version === 1 ? "demo" : null)) : null;
  if (s.demo && !demoSets.has(sampleId)) throw Error("找不到该项目的示例文稿");
  let data = s.demo
    ? null
    : new File([f.slice(end)], String(s.name) + ".pdf", {
        type: "application/pdf",
      });
  let d = data ? await openPDF(data) : null;
  if (s.pages.length !== (d?.numPages ?? demoSets.get(sampleId).pages.length))
    throw Error("项目页数不匹配");
  await launch(d, data, s, cryptoKey(), sampleId);
}
async function clipboard(s, msg = "已复制") {
  try {
    await navigator.clipboard.writeText(s);
    toast(msg);
  } catch {
    modal(
      "复制文本",
      '<p>浏览器限制了剪贴板访问，请使用 Ctrl / ⌘ C 复制。</p><textarea readonly id="manual"></textarea>',
      [["完成"]],
    );
    $("manual").value = s;
    $("manual").select();
  }
}
async function copyImage() {
  let c = canvas(1, 1);
  if (!baseImage || renderedID !== meta.page)
    return toast("请等当前页加载完成");
  stamp(c, baseImage);
  drawInk(c, current(), false, false);
  const blob = new Promise((r) => c.toBlob(r, "image/png"));
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("已复制当前页图片");
  } catch {
    download([await blob], meta.name + "_" + meta.page + ".png", "image/png");
    toast("浏览器无法复制图片，已改为下载");
  }
}
// The dialog is in the top layer. Keep its listbox inside it, outside the scrolling body.
let openChoice = null;
function closeChoice() {
  if (!openChoice) return;
  const { trigger, popup, dispose } = openChoice;
  openChoice = null;
  dispose();
  popup.remove();
  trigger.setAttribute("aria-expanded", "false");
  trigger.removeAttribute("aria-activedescendant");
  trigger.removeAttribute("aria-controls");
}
function choicePosition(box, anchor, width, height) {
  const inset = 10, gap = 7;
  const above = anchor.top - box.top - inset - gap;
  const below = box.bottom - anchor.bottom - inset - gap;
  const up = above >= height || above >= below;
  const space = Math.max(0, up ? above : below);
  return {
    left: Math.max(inset, Math.min(anchor.left - box.left, box.width - inset - width)),
    top: up ? anchor.top - box.top - gap - Math.min(space, height) : anchor.bottom - box.top + gap,
    space, up,
  };
}
function importChoice(id, options) {
  const trigger = $(id);
  const dialog = $("modal");
  const label = trigger.getAttribute("aria-label");
  function update(values, value) {
    options = values;
    const item = options.find(row => row[0] === value) || options[0];
    if (!item) return;
    const [key, name, icon] = item;
    trigger.value = key;
    trigger.innerHTML = (icon ? ic(icon) : "") + "<span>" + esc(name) + "</span>" + ic("chevron-down");
  }
  function open() {
    if (openChoice?.trigger === trigger) return;
    closeChoice();
    const popup = document.createElement("div");
    popup.id = id + "List";
    popup.className = "import-options";
    popup.setAttribute("role", "listbox");
    popup.setAttribute("aria-label", label);
    popup.innerHTML = options.map(([key, name, icon, group], i) =>
      `<div id="${id}Item${i}" role="option" data-index="${i}" aria-selected="${key === trigger.value}"${group ? ' class="new-group"' : ""}>
        ${icon ? ic(icon) : ""}<span>${esc(name)}</span>${ic("check")}
      </div>`
    ).join("");
    dialog.append(popup);
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", popup.id);
    trigger.focus({ preventScroll:true });
    const rows = Array.from(popup.children);
    let index = -1;
    function highlight(i, scroll) {
      if (i < 0 || i >= rows.length) return;
      rows[index]?.classList.remove("hover");
      index = i;
      const row = rows[index];
      row.classList.add("hover");
      trigger.setAttribute("aria-activedescendant", row.id);
      if (scroll) {
        const y = row.offsetTop;
        const end = y + row.offsetHeight + 6;
        if (y - 6 < popup.scrollTop) popup.scrollTop = y - 6;
        else if (end > popup.scrollTop + popup.clientHeight) popup.scrollTop = end - popup.clientHeight;
      }
    }
    function choose(i) {
      const key = options[i][0];
      closeChoice();
      if (trigger.value !== key) {
        update(options, key);
        trigger.dispatchEvent(new Event("change", { bubbles:true }));
      }
      trigger.focus({ preventScroll:true });
    }
    function position() {
      if (!trigger.isConnected || trigger.hidden) return closeChoice();
      const anchor = trigger.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const rect = choicePosition(bounds, anchor, popup.offsetWidth, popup.scrollHeight);
      if (rect.space < 48) return closeChoice();
      popup.style.maxHeight = rect.space + "px";
      popup.style.left = rect.left + "px";
      popup.style.top = rect.top + "px";
      popup.dataset.side = rect.up ? "top" : "bottom";
    }
    const events = new AbortController();
    const {signal} = events;
    function keydown(e) {
      if (e.isComposing || e.ctrlKey || e.metaKey) return;
      switch (e.key) {
        case "Escape": closeChoice(); break;
        case "Tab": closeChoice(); return;
        case "Enter": case " ": choose(index); break;
        case "ArrowDown": highlight(Math.min(index + 1, rows.length - 1), true); break;
        case "ArrowUp": highlight(Math.max(index - 1, 0), true); break;
        case "Home": highlight(0, true); break;
        case "End": highlight(rows.length - 1, true); break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
    }
    openChoice = { trigger, popup, dispose: () => events.abort() };
    trigger.addEventListener("keydown", keydown, { signal });
    trigger.addEventListener("blur", closeChoice, { signal });
    document.addEventListener("pointerdown", e => {
      if (popup.contains(e.target) || trigger.contains(e.target)) return;
      // A click on the backdrop dismisses one layer at a time.
      if (e.target === dialog) e.stopPropagation();
      closeChoice();
    }, {capture:true, signal});
    popup.onmousedown = e => { if (e.target.closest("[role=option]")) e.preventDefault(); };
    popup.onpointermove = e => {
      const row = e.target.closest("[role=option]");
      if (row && e.pointerType !== "touch" && +row.dataset.index !== index)
        highlight(+row.dataset.index, false);
    };
    popup.onclick = e => {
      const row = e.target.closest("[role=option]");
      if (row) choose(+row.dataset.index);
    };
    $("body").addEventListener("scroll", closeChoice, {passive:true, signal});
    window.addEventListener("resize", position, {passive:true, signal});
    position();
    highlight(options.findIndex(row => row[0] === trigger.value), true);
  }
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.onclick = () => openChoice?.trigger === trigger ? closeChoice() : open();
  trigger.onkeydown = e => {
    if (openChoice?.trigger === trigger || !["ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
    e.preventDefault();
    open();
  };
  update(options);
  return update;
}

function parseNotes(raw, { mode = "auto", start = 1, level } = {}) {
  const source = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const pages = new Map(), invalid = [], duplicates = [];
  const limit = meta.pages.length;
  const first = Math.max(1, Math.trunc(Number(start)) || 1);
  let heads = 0, prefix = "", method = mode;
  function put(id, text) {
    let length = null;
    const note = text.replace(/^\s*<!--\s*(?:duration|时长|用时)\s*[:：]\s*(\d+)(?::([0-5]\d))?\s*(?:s|秒)?\s*-->\s*/i,
      (_, n, secs) => {
        length = clamp(secs == null ? +n : +n * 60 + Number(secs), 0, 86400);
        return "";
      }).replace(/^(?:[ \t]*\n)+|\s+$/g, "");
    if (id < 1 || id > limit || !Number.isSafeInteger(id)) invalid.push(id);
    else if (pages.has(id)) duplicates.push(id);
    else pages.set(id, { note, length });
  }
  if (mode === "single" || !source.trim()) {
    if (source.trim()) pages.set(meta.page, { note: source.trim(), length: null });
    return { pages, invalid, duplicates, heads, method: "single", prefix };
  }

  // Strip only an enclosing Markdown wrapper, never an embedded example.
  let s = source.trimEnd().replace(/^(?:[ \t]*\n)+/, "");
  const wrap = /^(`{3,}|~{3,})[ \t]*(?:md|markdown)[ \t]*\n([\s\S]*?)\n\1[ \t]*$/i.exec(s);
  if (wrap && !wrap[2].split("\n").some(l => l.trim() === wrap[1])) s = wrap[2];
  const lines = s.split("\n");
  // A YAML front matter block isn't a pair of slide breaks.
  if (lines[0]?.trim() === "---" && /^[\w\u4e00-\u9fff-]+\s*:/.test(lines[1] || "")) {
    const end = lines.findIndex((l, i) => i > 1 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) lines.splice(0, end + 1);
  }
  function number(token) {
    if (/^\d+$/.test(token)) return Number(token);
    const digits = "零一二三四五六七八九", units = { 十:10, 百:100, 千:1000 };
    let n = 0, digit = 0;
    for (const c of token.replaceAll("〇","零").replaceAll("两","二")) {
      if (units[c]) {
        n += (digit || 1) * units[c];
        digit = 0;
      } else digit = digit * 10 + digits.indexOf(c);
    }
    return n + digit;
  }
  function marker(line) {
    const hash = line.match(/^#{1,6}\s*/);
    let label = line.slice(hash?.[0].length || 0);
    const comment = label.match(/^<!--\s*(.*?)\s*-->$/);
    if (comment) label = comment[1];
    label = label.replace(/^[-+*]\s+(?=(?:[*_【\[])*(?:第|幻灯片|slide|page|ppt|p\.?\s*\d))/i, "");
    const wrapped = /^(?:\*\*|__|【|\[|（|\()/.test(label);
    const head = label.replace(/^(?:(?:\*\*|__|【|\[|（|\()\s*)+/, "")
      .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248));
    const marker = head.match(/^(?:(?:第\s*)?(\d+|[零〇一二两三四五六七八九十百千]+)\s*(?:页|頁|張|张|幅|幻灯片)|(?:slides?|page|ppt|p|幻灯片|页码|页)\s*[.．#：:_-]?\s*(?:第\s*)?(\d+|[零〇一二两三四五六七八九十百千]+)(?:\s*[页張张])?|(\d+)\s*[/／]\s*\d+)(?=$|[\s:：|｜、,，.。\-—–·（(【\[】\])）*_])/i);
    const m = marker || ((hash || wrapped || comment) &&
      head.match(/^(\d+)(?![.．]\d)(?=$|[\s|｜:：、，.)）．\-—–】\]*_])/));
    if (!m) return null;
    const id = number(m.slice(1).find(Boolean));
    const tail = head.slice(m[0].length);
    const rest = tail.replace(/^(?:(?:\*\*|__|】|\]|）|\))\s*)+/, "").trim();
    const body = rest.replace(/^[:：]\s*/, "");
    const inline = !comment && (/^[:：]/.test(rest) ||
      (wrapped && /^[】\]）)]/.test(tail) && !/^[|｜—-]/.test(rest)));
    const closed = wrapped && /^(?:\*\*|__)/.test(label) && !/^(?:\*\*|__)/.test(tail);
    return { id, inline:inline ? (closed ? body.replace(/(\*\*|__)$/, "") : body) : "",
      weak:!marker, depth:hash ? hash[0].trim().length : 0 };
  }
  const candidates = [], headings = [], separators = [], breaks = [], items = [];
  let fence = "", math = "", inComment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], t = line.trim();
    if (fence) {
      if (t.startsWith(fence) && (t === fence || [...t].every(c => c === fence[0]))) fence = "";
      continue;
    }
    if (math) {
      if (t.endsWith(math)) math = "";
      continue;
    }
    if (inComment) {
      if (t.includes("-->")) inComment = false;
      continue;
    }
    if (!t) { breaks.push(i); continue; }
    if (/^(?:\t| {4})/.test(line)) continue;
    const f = t.match(/^(`{3,}|~{3,})/);
    if (f) { fence = f[0]; continue; }
    if (t.startsWith("<!--") && !t.includes("-->")) { inComment = true; continue; }
    if (t === "$$" || (t.startsWith("$$") && !t.endsWith("$$"))) { math = "$$"; continue; }
    if (t.startsWith("\\[") && !t.endsWith("\\]")) { math = "\\]"; continue; }
    const item = marker(t);
    if (item) candidates.push({ ...item, i });
    if (mode === "list") {
      const n = line.match(/^(?:\d+|[一二三四五六七八九十百]+)[、)）.．:：](?!\d)\s*(.+)$/);
      if (n) items.push({ i, body:n[1] });
    }
    const h = t.match(/^(#{1,6})[ \t]+(\S.*)$/);
    if (h) headings.push({ i, depth:h[1].length, label:h[2] });
    if (/^(?:-{3,}|\*{3,}|_{3,}|<!--\s*(?:slide|pagebreak|page-break|next|分页)\s*-->)$/i.test(t))
      separators.push(i);
  }
  // Keep numbered subsections inside an explicitly numbered slide.
  const anchors = candidates.filter(m => !m.weak);
  const marks = candidates.filter(m => !m.weak || !anchors.length ||
    (m.depth && m.depth === anchors[0].depth));
  const levels = [...new Set(headings.map(h => h.depth))].sort();
  const groups = levels.map(depth => headings.filter(h => h.depth === depth));
  const matching = groups.find(g => g.length > 1 && g.length === limit);
  const headingsForSplit = (level && groups.find(g => g[0].depth === +level))
    || matching || groups.find(g => g.length > 1) || groups[0] || [];
  const section = (from, until) => lines.slice(from, until).join("\n").trimEnd().replace(/^(?:[ \t]*\n)+/, "");
  if (mode === "auto") {
    if (marks.length) method = "numbers";
    else if (separators.length) method = "separators";
    else if (matching) method = "headings";
    else method = "single";
  }
  if (method === "numbers" && marks.length) {
    heads = marks.length;
    prefix = section(0, marks[0].i);
    const rules = new Set(separators);
    marks.forEach(({ i, id, inline, depth }, index) => {
      let end = marks[index + 1]?.i ?? lines.length;
      // Ignore decorative rules placed between numbered slides.
      while (end > i + 1 && !lines[end - 1].trim()) end--;
      if (rules.has(end - 1) && index < marks.length - 1) end--;
      const body = section(i + 1, end);
      put(id, depth && body ? body : [inline, body].filter(Boolean).join("\n"));
    });
  } else if (method === "headings" && headingsForSplit.length) {
    heads = headingsForSplit.length;
    prefix = section(0, headingsForSplit[0].i);
    headingsForSplit.forEach(({i}, index) => {
      put(first + index, section(i, headingsForSplit[index + 1]?.i ?? lines.length));
    });
  } else if (method === "list" && items.length) {
    heads = items.length;
    prefix = section(0, items[0].i);
    items.forEach(({ i, body }, index) => {
      put(first + index, [body, section(i + 1, items[index + 1]?.i ?? lines.length)]
        .filter(Boolean).join("\n"));
    });
  } else if (method === "separators" || method === "paragraphs") {
    const boundaries = method === "paragraphs" ? breaks : separators;
    let from = 0, offset = 0;
    for (const end of [...boundaries, lines.length]) {
      const body = section(from, end);
      if (body || (method === "separators" && from > 0 && end < lines.length)) {
        put(first + offset++, body);
      }
      from = end + 1;
    }
    heads = offset;
  } else if (method === "single") {
    put(meta.page, lines.join("\n"));
  }
  return { pages, invalid, duplicates, heads, method, prefix, levels,
    level: headingsForSplit[0]?.depth, headingCount: headingsForSplit.length };
}
let lastImport = null;
function undoImport() {
  if (lastImport?.session !== activeSession) return;
  let n = 0;
  for (const { id, before, after } of lastImport.changes) {
    const p = meta.pages[id - 1];
    if (p.note !== after.note || p.duration !== after.duration) continue;
    Object.assign(p, before);
    n++;
  }
  const skipped = lastImport.changes.length - n;
  lastImport = null;
  if (n) {
    dirty();
    noteView(true);
  }
  toast("已撤销 " + n + " 页导入" + (skipped ? "，保留了之后编辑的 " + skipped + " 页" : ""));
}
function writeNotes(entries, strategy) {
  const changes = [];
  for (const [id, item] of entries) {
    const p = meta.pages[id - 1];
    if (!p || (strategy === "blank" && p.note.trim())) continue;
    const before = { note:p.note, duration:p.duration };
    if (item.note.trim()) {
      p.note = strategy === "append" && p.note.trim()
        ? p.note + "\n\n" + item.note : item.note;
    }
    if (item.length != null) p.duration = item.length;
    if (p.note !== before.note || p.duration !== before.duration)
      changes.push({ id, before, after:{note:p.note, duration:p.duration} });
  }
  if (!changes.length) return 0;
  lastImport = { session:activeSession, changes };
  dirty();
  noteView(true);
  return changes.length;
}
function review(raw = "") {
  const session = activeSession;
  modal(
    "导入讲稿",
    `<div class="import-grid">
      <section class="import-source">
        <div class="import-head"><span>讲稿原文</span>
          <button id="readNotes" class="flat">${ic("folder-open")}选择文件</button>
          <input type="file" accept=".md,.markdown,.mdown,.mkd,.txt" id="importFile" hidden>
        </div>
        <textarea spellcheck="false" id="pasteArea" aria-label="讲稿原文" placeholder="在这里粘贴讲稿，或拖入文件…&#10;&#10;第1页&#10;今天要介绍的是……&#10;&#10;第2页&#10;从这个例子开始。"></textarea>
        <div class="import-controls">
          <button type="button" class="import-choice" id="splitMode" aria-label="分页方式"></button>
          <button type="button" class="import-choice" id="headingLevel" aria-label="标题层级" hidden></button>
          <label id="startLabel" hidden>从第 <input type="number" id="firstPage" min="1" max="${meta.pages.length}" required value="1" aria-label="起始页"> 页起</label>
        </div>
      </section>
      <section class="import-target">
        <div class="import-head">
          <span id="matchInfo" aria-live="polite">分页预览</span>
          <button class="flat" id="all" hidden>取消全选</button>
        </div>
        <div id="matches"></div>
        <div class="import-controls"><button type="button" class="import-choice" id="strategy" aria-label="写入方式"></button></div>
      </section>
    </div>`,
    [["取消"], ["确认导入", commit, "dark"]], "import-panel",
  );
  $("actions").insertAdjacentHTML("afterbegin",
    '<div id="importHint" role="status"></div>');
  const area = $("pasteArea"), mode = $("splitMode"), level = $("headingLevel"),
    first = $("firstPage"), strategy = $("strategy"), hint = $("importHint"),
    list = $("matches"), applyButton = q("button.dark", $("actions"));
  importChoice("splitMode", [
    ["auto", "自动识别", "scan-text"],
    ["numbers", "按页码", "hash", true],
    ["separators", "按分隔线", "separator-horizontal"],
    ["headings", "按标题", "heading"],
    ["paragraphs", "按空行", "pilcrow"],
    ["list", "按编号列表", "list-ordered"],
    ["single", "整段放入当前页", "file-text", true],
  ]);
  importChoice("strategy", [
    ["replace", "替换选中页", "replace"],
    ["append", "追加在原稿后", "clipboard-plus"],
    ["blank", "仅填空白页", "square-dashed"],
  ]);
  const setLevels = importChoice("headingLevel", []);
  const omitted = new Set();
  let parsed, keys = [], timer, loadId = 0, pending = false;
  area.value = raw;
  function mine() {
    return session === activeSession && $("modal").open && $("pasteArea") === area;
  }
  function sync() {
    const inputs = qa("[data-import]", list);
    let total = 0, count = 0;
    for (const box of inputs) {
      const id = +box.dataset.import;
      box.disabled = strategy.value === "blank" && !!meta.pages[id-1].note.trim();
      box.checked = !box.disabled && !omitted.has(id);
      if (!box.disabled) total++;
      if (box.checked) count++;
    }
    $("all").hidden = !total;
    $("all").textContent = count === total ? "取消全选" : "全选";
    applyButton.disabled = pending || !count || !!parsed.duplicates.length ||
      (!$("startLabel").hidden && !first.validity.valid);
    applyButton.textContent = count ? "导入 " + count + " 页" : "确认导入";
    hint.textContent = !count && inputs.length && !total
      ? "这些页面都有讲稿，已全部跳过。" : hint.dataset.message;
  }
  function refresh() {
    clearTimeout(timer);
    if (!mine()) return;
    pending = false;
    parsed = parseNotes(area.value, { mode:mode.value, start:+first.value, level:mode.value === "headings" ? +level.value : null });
    const method = parsed.method;
    $("startLabel").hidden = !["separators","headings","paragraphs","list"].includes(method);
    if (openChoice?.trigger === level) closeChoice();
    level.hidden = mode.value !== "headings" || !(parsed.levels?.length > 1);
    if (!level.hidden) {
      setLevels(parsed.levels.map(n => [String(n), "H" + n]), String(parsed.level));
    }
    keys = [...parsed.pages].filter(([, o]) => o.note.trim() || o.length != null);
    const how = {numbers:"按页码", headings:"按标题", separators:"按分隔线", paragraphs:"按空行", list:"按编号列表", single:"当前页"};
    $("matchInfo").textContent = keys.length ? how[method] + " · " + keys.length + " 页" : "分页预览";
    const warnings = [];
    if (parsed.duplicates.length) warnings.push("页码重复，请修改第 " + parsed.duplicates.join("、") + " 页。");
    if (parsed.invalid.length) warnings.push("超出范围，已跳过 " + parsed.invalid.length + " 页（" + parsed.invalid.slice(0,5).join("、") + (parsed.invalid.length > 5 ? "…" : "") + "）。");
    if (parsed.prefix && !/^[-*_\s]+$/.test(parsed.prefix)) warnings.push("首个分页标记之前的内容未导入。");
    if (mode.value === "auto" && method === "single" && parsed.headingCount > 1)
      warnings.push("标题数量与页数不同。如需拆分，请选「按标题」。");
    hint.classList.toggle("attention", !!warnings.length);
    hint.dataset.message = warnings.join(" ") || (keys.length ? "只写入勾选的页面，空段落不会清空原稿。" : "支持 Markdown 和纯文本。");
    list.innerHTML = keys.map(([id, p]) => {
      const existing = !!meta.pages[id-1].note.trim();
      return `<label class="import-page"><input type="checkbox" data-import="${id}" aria-label="第 ${id} 页"><span>
        <span class="import-index">第 ${id} 页${p.length != null ? " · " + p.length + " 秒" : ""}<small>${existing ? "已有讲稿" : "空白"}</small></span>
        <span class="import-snippet" title="${esc(p.note.slice(0,1500))}">${esc(p.note.slice(0,260) || "仅设置时长")}</span></span></label>`;
    }).join("") ||
      `<div class="import-empty">${ic("files")}<strong>${area.value.trim() ? "没有匹配的页面" : "按页预览讲稿"}</strong><span>${area.value.trim() ? "试试其他分页方式，或整段放入当前页。" : "用「第 1 页」「Slide 2」或单独一行的 --- 分页。没有页码时，也可以按标题或空行拆分。"}</span></div>`;
    sync();
  }
  function commit() {
    if (!mine() || pending || applyButton.disabled) return;
    const n = writeNotes(keys.filter(([id]) => !omitted.has(id)), strategy.value);
    dismiss();
    if (!n) return toast("讲稿没有变化");
    toast("已导入 " + n + " 页讲稿", 6000);
    const revert = document.createElement("button");
    revert.textContent = "撤销";
    revert.onclick = undoImport;
    $("toast").append(revert);
  }
  async function fromFile(f) {
    if (!f || !mine()) return;
    if (!/\.(md|markdown|txt|mdown|mkd)$/i.test(f.name)) {
      hint.textContent = "请选择 Markdown 或 TXT 讲稿。";
      return;
    }
    clearTimeout(timer);
    const id = ++loadId;
    pending = applyButton.disabled = true;
    try {
      const text = await f.text();
      if (!mine() || id !== loadId) return;
      area.value = text;
      level.value = "";
      omitted.clear();
      refresh();
    } catch {
      if (mine() && id === loadId) {
        refresh();
        hint.textContent = "文件读取失败，请直接粘贴文字。";
      }
    }
  }
  click("readNotes", () => $("importFile").click());
  $("importFile").onchange = e => {
    fromFile(e.target.files[0]);
    e.target.value = "";
  };
  const surface = q(".import-grid");
  for (const type of ["dragover","drop"]) surface.addEventListener(type, e => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    if (type === "drop") fromFile(e.dataTransfer.files[0]);
  });
  area.oninput = () => {
    ++loadId;
    clearTimeout(timer);
    pending = true;
    applyButton.disabled = true;
    timer = setTimeout(refresh, 105);
  };
  mode.onchange = () => { level.value = ""; omitted.clear(); refresh(); };
  level.onchange = first.oninput = () => { omitted.clear(); refresh(); };
  strategy.onchange = sync;
  list.onchange = e => {
    const id = Number(e.target.dataset.import);
    if (e.target.checked) omitted.delete(id);
    else omitted.add(id);
    sync();
  };
  click("all", () => {
    const boxes = qa("[data-import]:not(:disabled)", list);
    const clear = boxes.every(b => b.checked);
    for (const box of boxes) {
      if (clear) omitted.add(+box.dataset.import);
      else omitted.delete(+box.dataset.import);
    }
    sync();
  });
  refresh();
  if (!raw) area.focus();
}
click("paste", () => review());
document.addEventListener("paste", e => {
  if (e.defaultPrevented || !meta || show || loading || $("modal").open ||
      e.target.closest?.("textarea,input,select,[contenteditable]")) return;
  const text = e.clipboardData?.getData("text/plain");
  if (!text?.trim()) return;
  e.preventDefault();
  review(text);
});
function speechContext() {
  if (meta.sampleId === DEFAULT_DEMO ||
      (file && [sample[0].title, "俄耳普斯"].includes(meta.name) && meta.pages.length === sample.length))
    return {
      kind: "神话故事",
      style: "保留英文封面。中文讲稿中使用“俄耳普斯”和“欧律狄刻”。以第三人称按事件顺序讲述，语气冷静克制。写清人物的行动和对话，用自然的段落，避免抒情和刻意反复。不揣测回头的原因，不解释寓意。",
      hint: "补充要求，例如简化对白，限时 30 秒",
    };
  return {
    kind: "学术报告",
    style: "使用自然、准确的口语，保留数据、条件与专业术语。对无法确认的内容请标明，不要补造。",
    hint: "补充要求，例如面向临床医生，限时 30 秒",
  };
}
function illustratedPageContext(p) {
  if (meta.sampleId !== DEFAULT_DEMO || !p.illustration) return null;
  return `页面文字\n${p.text || "（无）"}\n\n画面描述\n${p.illustration}`;
}
function aiRequest(kind = "润色讲稿") {
  const context = speechContext();
  modal(
    "自定义 AI 提示词",
    `<div class="row"><select id="task" aria-label="任务">${["生成讲稿", "润色讲稿", "精简讲稿", "解释公式与图表", "补充过渡语", "模拟现场提问", "翻译为英文", "检查讲稿与页面的一致性"].map((s) => "<option " + (kind === s ? "selected" : "") + ">" + s + "</option>").join("")}</select><select id="scope" aria-label="页面范围"><option value="one">当前页</option><option value="range">指定原始页码</option><option value="all">全部放映页</option></select><input id="range" placeholder="如 1-5,8" hidden style="width:120px"></div><div class="row"><input id="request" placeholder="${context.hint}" style="flex:1"></div><p>核对下方内容后复制到大模型对话。图表和复杂公式请另附页面图片。此处不会自动发送内容。</p><textarea id="result" aria-label="可编辑的上下文"></textarea>`,
    [
      ["取消"],
      [
        "复制页面图片",
        () => {
          dismiss();
          copyImage();
        },
      ],
      [
        "复制文本",
        () => {
          let s = $("result").value;
          if (!s) return;
          dismiss();
          clipboard(s, "已复制，可粘贴到大模型对话");
        },
        "dark",
      ],
    ],
    "wide",
  );
  let token = 0;
  async function fill() {
    let t = ++token,
      sc = $("scope").value,
      ids = sc === "all" ? visible() : [meta.page];
    $("range").hidden = sc !== "range";
    if (sc === "range") {
      let set = new Set();
      for (let x of $("range").value.split(/[,，、 ]+/)) {
        let [a, b] = x.split("-").map(Number);
        if (!Number.isInteger(a) || a < 1) continue;
        for (let i = a; i <= Math.min(b || a, meta.pages.length); i++)
          set.add(i);
      }
      ids = [...set];
    }
    let out = $("result");
    out.value = "";
    out.placeholder = "正在读取页面文字…";
    if (!ids.length) {
      out.placeholder = "请填写有效页码";
      return;
    }
    for (let id of new Set([...ids, nextID(-1), nextID()])) {
      if (t !== token) return;
      await pageText(id);
    }
    if (t !== token || !out.isConnected) return;
    out.value =
      `请为${context.kind}《${meta.name}》${$("task").value}。${context.style}\n${$("request").value}\n请仅返回 Markdown，按原始页码使用“## 第N页｜标题”分隔。${ids.length === 1 ? "\n前一页：" + (nextID(-1) ? title(nextID(-1)) : "无") + "\\n后一页：" + (nextID() ? title(nextID()) : "无") : ""}\n\n`.replace(
        "\\n后一页",
        "\n后一页",
      ) +
      ids
        .map((id) => {
          let p = meta.pages[id - 1];
          const body = illustratedPageContext(p) ??
            "页面文字：\n" + (p.text || "当前页未提取到文字，请参照图片。");
          return `## 第${id}页｜${title(id)}\n计划用时：${duration(p) || 30} 秒\n${body}\n\n原讲稿：\n${p.note || "（空白）"}`;
        })
        .join("\n\n");
  }
  for (let k of ["scope", "task", "request", "range"]) $(k).oninput = fill;
  fill();
}
click("copyNote", () => {
  const text = current().note;
  if (text.trim()) clipboard(text, "已复制第 " + meta.page + " 页讲稿");
});
click("copyOptions", (e) =>
  menu(e.currentTarget, [
    ["files", "复制整份讲稿", () => clipboard(markdown(), "已复制整份 Markdown 讲稿")],
    ["image", "复制本页图片", copyImage],
    ["file-text", "复制页面内容和讲稿", async () => {
      const session = activeSession, id = meta.page;
      await pageText(id);
      if (session !== activeSession || id !== meta.page) return;
      const p = current();
      const body = illustratedPageContext(p) || p.text || "本页未识别到文字，请另附页面图片。";
      clipboard(meta.name + "\n\n" + body + "\n\n讲稿\n" + markdown([id]), "已复制页面内容和讲稿");
    }],
    null,
    ["sparkles", "自定义 AI 提示词", () => aiRequest(current().note.trim() ? "润色讲稿" : "生成讲稿")],
  ]),
);
function pick(mdOnly = false) {
  let el = $("files");
  el.accept = mdOnly ? ".md,.markdown,.mdown,.mkd,.txt" : ".pdf,.md,.markdown,.mdown,.mkd,.txt,.folio";
  el.value = "";
  el.click();
}
click("open", () => pick());
click("export", (e) =>
  menu(e.currentTarget, [
    ["file-down", "导出 Markdown 讲稿", exportNotes],
    ["package", "保存完整项目 (.folio)", project],
    ["image", "复制当前页图片", copyImage],
    ...(!pdfModules ? [
      null,
      ["monitor-down", "下载 Windows 版 (.exe)", downloadWindows],
      ["app-window", "下载离线网页 (.html)", offline],
    ] : []),
  ]),
);
click("noteMore", (e) =>
  menu(e.currentTarget, [
    ["file-up", "导入讲稿", () => review()],
    ...(lastImport?.session === activeSession ? [["undo-2", "撤销上次导入", undoImport]] : []),
    ["file-down", "导出 Markdown 讲稿", exportNotes],
    ["sparkles", "自定义 AI 提示词", () => aiRequest(current().note.trim() ? "润色讲稿" : "生成讲稿")],
    ["timer", "设置本页用时", () => editTime(meta.page)],
    [
      "list-restart",
      "重置示例文稿",
      () => {
        if (confirm("放弃对示例的修改并恢复初始状态？"))
          launch(null, null, null, meta.key, meta.sampleId);
      },
      !!pdf,
    ],
  ]),
);
function cryptoKey() {
  return Array.from(crypto.getRandomValues(new Uint32Array(3))).join("-");
}
async function loadFiles(ls) {
  if (!ls.length || show || loading) return;
  let fs = [...ls],
    f = fs.find((f) => /\.pdf$/i.test(f.name)),
    notes = fs.find((f) => /\.(md|markdown|mdown|mkd|txt)$/i.test(f.name)),
    pr = fs.find((f) => /\.folio$/i.test(f.name));
  if (!pr && !f && !notes)
    return toast("支持 PDF、Markdown、TXT 或 Eliune 项目");
  if (fs.length !== (pr ? 1 : Number(!!f) + Number(!!notes)))
    return toast("一次请打开一份 PDF 和一份讲稿，或单个项目");
  loading = true;
  try {
    if (f || pr) {
      toast("正在打开文稿…", 30000);
      if (pr) await restore(pr);
      else {
        let d = await openPDF(f);
        await launch(d, f, null, cryptoKey());
      }
      toast("已打开 " + meta.pages.length + " 页");
    }
    if (notes) review(await notes.text());
  } catch (e) {
    console.warn(e);
    modal(
      "未能打开文件",
      "<p>请检查文件是否完整，或换用未加密的 PDF、UTF-8 讲稿及 Eliune 项目。</p>",
      [["知道了"]],
    );
  } finally {
    loading = false;
  }
}
$("files").onchange = (e) => loadFiles(e.target.files);
for (let t of ["dragenter", "dragover", "dragleave", "drop"])
  addEventListener(t, (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    if (show || $("modal").open) return;
    if (t === "dragover" || t === "dragenter") $("dropMask").hidden = false;
    else if (t === "drop") {
      $("dropMask").hidden = true;
      loadFiles(e.dataTransfer.files);
    } else if (!e.relatedTarget) $("dropMask").hidden = true;
  });
async function recent(key) {
  if (loading || key === meta?.key) return;
  loading = true;
  try {
    const s = prefs.remember ? await io("docs", "get", key) : null;
    const sampleId = demoSets.has(key) ? key : s?.sampleId;
    if (sampleId) return await launch(null, null, s, key, sampleId);
    let f = await io("files", "get", key);
    if (!s || !f) throw Error();
    let d = await openPDF(f);
    await launch(d, f, s, key);
  } catch {
    toast("未能恢复本地文稿，请重新打开");
    if (!meta) await launch(null, null, null, cryptoKey(), DEFAULT_DEMO);
  } finally {
    loading = false;
  }
}
click("doc", async (e) => {
  let a = e.currentTarget,
    docs = [];
  if (prefs.remember)
    try {
      docs = (await io("docs", "getAll"))
        .filter((x) => x.key !== DEFAULT_DEMO)
        .sort((a, b) => b.when - a.when);
    } catch {}
  menu(a, [
    ["folder-open", "打开 PDF 或项目", () => pick()],
    ["file-up", "导入讲稿", () => pick(true)],
    null,
    ["presentation", "示例", () => recent(DEFAULT_DEMO)],
    ...(docs.length
      ? [
          null,
          "最近打开",
          ...docs
            .slice(0, 8)
            .map((d) => {
              const name = d.sampleId === DEFAULT_DEMO ? sample[0].title : d.name;
              const suffix = d.key === "demo" ? " · 旧版示例" : d.sampleId ? " · 副本" : "";
              return ["file-text", name + suffix, () => recent(d.key)];
            }),
        ]
      : []),
  ]);
});
async function clearDocs() {
  if (
    !confirm("清除所有已保存的课件和讲稿，同时关闭自动保存？当前文稿仍可导出。")
  )
    return;
  prefs.remember = false;
  apply();
  storage.set("last", null);
  try {
    for (const k of Object.keys(localStorage))
      if (k.startsWith("folio.position.")) localStorage.removeItem(k);
  } catch {}
  saved("仅本次");
  try {
    await Promise.all(["files", "docs"].map((k) => io(k, "clear")));
    dismiss();
    toast("本地记录已清空");
  } catch {
    alert("无法访问本地存储，请通过浏览器清理。");
  }
}
function downloadWindows() {
  const link = document.createElement("a");
  link.download = "Eliune-0.3.1-x64.exe";
  link.href = "./" + link.download;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
async function offline() {
  if (location.protocol === "file:") return toast("你正在使用离线版");
  try {
    let r = await fetch("./Eliune.html");
    if (!r.ok) throw Error();
    let h = await r.text();
    if (!h.includes("folio-desktop-v1")) throw Error();
    download([h], "Eliune.html", "text/html");
  } catch {
    toast("暂时无法下载，请使用随附的离线版 HTML");
  }
}

const undo = new Map(),
  redo = new Map();
let stroke = null,
  lastPointer = null;
function filterInk(paths) {
  return Array.isArray(paths)
    ? paths.filter(
        (p) =>
          p &&
          ["pen", "marker"].includes(p.type) &&
          /^#[a-f0-9]{6}$/i.test(p.color) &&
          Array.isArray(p.points) &&
          p.points.every(
            (pt) =>
              Array.isArray(pt) &&
              pt.length === 2 &&
              pt.every((x) => Number.isFinite(x) && x >= 0 && x <= 1),
          ),
      )
    : [];
}
function drawInk(c, p = current(), clear = true, withLaser = true) {
  let g = c.getContext("2d"),
    w = c.width,
    h = c.height;
  if (clear) g.clearRect(0, 0, w, h);
  g.save();
  g.lineJoin = g.lineCap = "round";
  for (let line of p.ink) {
    if (!line.points.length) continue;
    let mark = line.type === "marker";
    g.globalAlpha = mark ? 0.32 : 1;
    g.lineWidth = (mark ? 0.021 : 0.0034) * w;
    g.strokeStyle = line.color;
    g.beginPath();
    g.moveTo(line.points[0][0] * w, line.points[0][1] * h);
    for (let [x, y] of line.points) g.lineTo(x * w + 0.01, y * h + 0.01);
    g.stroke();
  }
  g.restore();
  if (withLaser && laser) {
    let [x, y] = laser;
    g.save();
    g.beginPath();
    g.arc(x * w, y * h, w * 0.007, 0, Math.PI * 2);
    g.shadowColor = "#ff2424";
    g.shadowBlur = w * 0.012;
    g.fillStyle = "#ff3030";
    g.fill();
    g.strokeStyle = "#fff";
    g.lineWidth = w * 0.0015;
    g.stroke();
    g.restore();
  }
}
let inkFrame = 0,
  laserFrame = 0;
function scheduleInk() {
  if (!inkFrame)
    inkFrame = requestAnimationFrame(() => {
      inkFrame = 0;
      refreshInk();
    });
}
function updateLaser() {
  if (laserFrame) return;
  laserFrame = requestAnimationFrame(() => {
    laserFrame = 0;
    const dot = $("beacon"),
      p = $("showpaper");
    dot.hidden = !laser || !show;
    if (!dot.hidden)
      dot.style.transform =
        "translate3d(" +
        (laser[0] * p.clientWidth - 6) +
        "px," +
        (laser[1] * p.clientHeight - 6) +
        "px,0)";
    if (!audience || audience.closed) return;
    try {
      const marker = audience.document.getElementById("pointerDot");
      if (!marker) return;
      marker.hidden = !laser || black || !show;
      if (marker.hidden) return;
      const W = audience.innerWidth,
        H = audience.innerHeight,
        w = Math.min(W, H * current().ratio),
        h = w / current().ratio;
      marker.style.transform =
        "translate3d(" +
        ((W - w) / 2 + laser[0] * w - 8) +
        "px," +
        ((H - h) / 2 + laser[1] * h - 8) +
        "px,0)";
    } catch {}
  });
}
function refreshInk() {
  if (inkFrame) {
    cancelAnimationFrame(inkFrame);
    inkFrame = 0;
  }
  let c = q(".ink", $(show ? "showpaper" : "paper"));
  if (
    baseImage &&
    (c.width !== baseImage.width || c.height !== baseImage.height)
  ) {
    c.width = baseImage.width;
    c.height = baseImage.height;
  }
  drawInk(c, current(), true, false);
  if (show) sendScreen(false);
}
function updateThumb(id) {
  let el = q('#list canvas[data-page="' + id + '"]'),
    img = thumbCache.get(id) || cache.get(id);
  if (el && img) stampThumb(el, img, id);
}
function setTool(t) {
  tool = t;
  laser = null;
  for (let k of ["paper", "showpaper"]) $(k).dataset.tool = t;
  updateTools();
  $("toolset").hidden = show || tool === "pointer";
  $("mark").classList.toggle("active", !$("toolset").hidden);
  updateLaser();
}
function updateTools() {
  qa("[data-tool].icon").forEach((b) =>
    b.classList.toggle("active", b.dataset.tool === tool),
  );
  qa("[data-action]").forEach((b) => {
    let a = b.dataset.action;
    b.disabled =
      a === "undo"
        ? !undo.get(meta.page)?.length
        : a === "redo"
          ? !redo.get(meta.page)?.length
          : !current().ink.length;
  });
  for (const d of qa(".dot")) {
    d.style.background = color;
    d.parentElement.setAttribute("aria-description", "当前为" + inkPalette.find(([, hex]) => hex === color)[0]);
  }
}
function historyPush(map) {
  let a = map.get(meta.page) || [];
  a.push(current().ink.slice());
  if (a.length > 40) a.shift();
  map.set(meta.page, a);
}
function track() {
  historyPush(undo);
  redo.delete(meta.page);
}
function changeInk(a) {
  let from = a === "undo" ? undo : redo;
  if (a === "clear") {
    track();
    current().ink = [];
  } else if (from.get(meta.page)?.length) {
    historyPush(from === undo ? redo : undo);
    current().ink = from.get(meta.page).pop();
  }
  inkChanged();
}
function inkChanged() {
  stroke = null;
  updateTools();
  refreshInk();
  updateThumb(meta.page);
  dirty();
}
for (let k of ["toolset", "liveTools"]) {
  let root = $(k);
  root.innerHTML =
    [
      ["mouse-pointer-2", "选择与拖动", "pointer"],
      ...(k === "liveTools" ? [["pointer", "激光笔 (L)", "laser"]] : []),
      ["pen-line", "画笔 (P)", "pen"],
      ["highlighter", "荧光笔 (H)", "marker"],
      ["eraser", "橡皮擦 (E)", "erase"],
    ]
      .map(([n, s, t]) => btn(n, s, 'data-tool="' + t + '"'))
      .join("") +
    '<button class="icon flat clr" title="笔迹颜色" aria-label="笔迹颜色" aria-expanded="false" aria-controls="menu"><span class="dot"></span></button><i class="sep"></i>' +
    btn("undo-2", "撤销标注", 'data-action="undo"') +
    btn("redo-2", "重做标注", 'data-action="redo"') +
    btn("trash-2", "清除本页标注", 'data-action="clear"');
  qa("[data-tool]", root).forEach(
    (el) => (el.onclick = () => setTool(el.dataset.tool)),
  );
  qa("[data-action]", root).forEach(
    (el) => (el.onclick = () => changeInk(el.dataset.action)),
  );
  q(".clr", root).onclick = (e) => {
    const anchor = e.currentTarget;
    menu(
      anchor,
      inkPalette.map(([label, hex]) => [
        "check",
        label,
        () => {
          color = hex;
          setTool(tool === "marker" ? "marker" : "pen");
          if (!e.detail) anchor.focus({ preventScroll: true });
        },
      ]),
    );
    if ($("menu").hidden) return;
    anchor.setAttribute("aria-expanded", "true");
    const choices = qa("#menu button");
    choices.forEach((el, i) => {
      const hex = inkPalette[i][1];
      el.style.setProperty("--ink", hex);
      el.setAttribute("aria-pressed", String(hex === color));
      el.onkeydown = (event) => {
        const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        choices[(i + step + choices.length) % choices.length].focus();
      };
    });
    if (!e.detail) q('[aria-pressed="true"]', $("menu")).focus();
  };
}
for (let c of qa(".paper .ink")) {
  let xy = (e) => {
    let r = c.getBoundingClientRect();
    return [
      clamp((e.clientX - r.left) / r.width, 0, 1),
      clamp((e.clientY - r.top) / r.height, 0, 1),
    ];
  };
  c.onpointerdown = (e) => {
    if (e.button !== 0 || renderedID !== meta.page) return;
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    lastPointer = {
      x: e.clientX,
      y: e.clientY,
      left: $("paperbox").scrollLeft,
      top: $("paperbox").scrollTop,
    };
    if (tool === "pen" || tool === "marker") {
      track();
      stroke = { type: tool, color, points: [xy(e)] };
      current().ink.push(stroke);
    } else if (tool === "erase") track();
    c.onpointermove(e);
  };
  c.onpointermove = (e) => {
    if (!meta) return;
    if (
      renderedID !== meta.page ||
      (tool !== "laser" && !c.hasPointerCapture(e.pointerId))
    )
      return;
    let pt = xy(e);
    if (tool === "laser") {
      laser = pt;
      updateLaser();
    } else if (c.hasPointerCapture(e.pointerId)) {
      if (tool === "pointer" && !show && lastPointer)
        $("paperbox").scrollTo(
          lastPointer.left + lastPointer.x - e.clientX,
          lastPointer.top + lastPointer.y - e.clientY,
        );
      if (tool === "pointer") return;
      if (stroke) stroke.points.push(pt);
      if (tool === "erase")
        current().ink = current().ink.filter(
          (line) =>
            !line.points.some(
              ([x, y]) =>
                Math.hypot(x - pt[0], (y - pt[1]) / current().ratio) < 0.022,
            ),
        );
      scheduleInk();
    }
  };
  c.onpointerleave = () => {
    if (laser) {
      laser = null;
      updateLaser();
    }
  };
  c.onlostpointercapture = () => {
    lastPointer = null;
    if (stroke || tool === "erase") inkChanged();
  };
  c.ondblclick = (e) => {
    if (!show && tool === "pointer")
      magnify(zoom === 1 ? 1.6 : 1, e.clientX, e.clientY);
  };
}
let pageElapsed = 0,
  lastSec = 0;
let audience = null,
  black = false,
  screenInfo = null,
  selected = null,
  route = null,
  confirmed = false,
  watch,
  hold = false,
  totalPlan = 0,
  elapsed = 0,
  started = 0,
  prvFrame = null;
function sendScreen(full) {
  if (!audience || audience.closed) return;
  try {
    if (black) {
      audience.document.getElementById("screenFrame").style.visibility =
        "hidden";
      return;
    }
    if (!baseImage || renderedID !== meta.page) return;
    let d = audience.document,
      main = d.getElementById("slide"),
      marks = d.getElementById("marks");
    if (!main || !marks) return;
    if (full || prvFrame !== baseImage) {
      stamp(main, baseImage);

      prvFrame = baseImage;
    }
    stamp(marks, q("#showpaper .ink"));
    d.getElementById("screenFrame").style.visibility = black
      ? "hidden"
      : "visible";
  } catch {}
}
function closeAudience() {
  clearInterval(watch);
  if (audience && !audience.closed) audience.close();
  audience = null;
  prvFrame = null;
}
function fullScreen(el) {
  try {
    let fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (fn) return Promise.resolve(fn.call(el));
    return Promise.reject();
  } catch {
    return Promise.reject();
  }
}
function blank() {
  black = !black;
  $("blackLabel").hidden = !black;
  $("black").classList.toggle("active", black);
  updateLaser();
  sendScreen(false);
}
function displayWindow() {
  closeMenu();
  closeAudience();
  let geometry = selected
    ? `,left=${selected.availLeft},top=${selected.availTop},width=${selected.availWidth},height=${selected.availHeight}`
    : ",width=1050,height=650";
  try {
    audience = window.open("", "_blank", "popup=yes" + geometry);
  } catch {
    audience = null;
  }
  if (!audience || audience.closed) {
    protect("blocked");
    return;
  }
  try {
    let d = audience.document;
    d.open();
    d.write(
      `<!doctype html><html lang="zh-CN"><head><title>Eliune · 观众屏</title><style>*{box-sizing:border-box}html,body,main{height:100%;margin:0;background:black;overflow:hidden}canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}body{cursor:none}button{position:fixed;bottom:26px;left:50%;transform:translateX(-50%);font:16px system-ui;color:white;background:#171e2ce6;border:1px solid #ffffff45;border-radius:12px;padding:11px 22px;cursor:pointer}button[hidden]{display:none}</style></head><body><main id="screenFrame"><canvas id="slide"></canvas><canvas id="marks"></canvas><span id="pointerDot" style="position:absolute;top:0;left:0;width:16px;height:16px;background:#f83940;box-shadow:0 0 0 1px #fff,0 0 11px 2px #f6323299;border-radius:50%;will-change:transform;pointer-events:none" hidden></span></main><button id="fs">点击全屏</button></body></html>`,
    );
    d.close();
    const favicon = document.querySelector('link[rel="icon"]');
    if (favicon) d.head.append(favicon.cloneNode(true));
    let b = d.getElementById("fs"),
      full = () => {
        b.hidden = true;
        fullScreen(d.documentElement).catch(() => {
          b.hidden = true;
          toast("请使用观众窗口的浏览器全屏快捷键");
        });
      };
    b.onclick = full;
    let clickTimer;
    d.ondblclick = () => {
      clearTimeout(clickTimer);
      if (!d.fullscreenElement) full();
    };
    d.onfullscreenchange = () => {
      b.hidden = !!d.fullscreenElement || confirmed;
    };
    d.onkeydown = (e) => {
      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        full();
      } else keys(e, true);
    };
    d.onclick = (e) => {
      if (e.target !== b && confirmed && show) {
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          if (show && confirmed) step(1);
        }, 235);
      }
    };
    watch = setInterval(() => {
      if (!audience || audience.closed) {
        closeAudience();
        if (show || route) protect("closed");
      }
    }, 500);
    if (show && baseImage) sendScreen(true);
    else {
      let id = route || meta.page;
      let draw = (c) => {
        if (!audience || audience.closed || show || route !== id || !c) return;
        let el = d.getElementById("slide");
        stamp(el, c);
        drawInk(el, meta.pages[id - 1], false, false);
      };
      draw(cache.get(id) || thumbCache.get(id));
      imageFor(id)
        .then(draw)
        .catch(() => toast("请检查当前页能否正常显示"));
    }
    protect("ready");
  } catch {
    closeAudience();
    protect("blocked");
  }
}
function pauseClock() {
  if (started) {
    elapsed += (performance.now() - started) / 1000;
    started = 0;
  }
  tick();
}
function resumeClock() {
  if (!started) started = performance.now();
  tick();
}
function tick() {
  if (!show) return;
  let sec = Math.floor(
    elapsed + (started ? (performance.now() - started) / 1000 : 0),
  );
  $("presenter").classList.toggle("running", !!started);
  lastSec = sec;
  let target = duration(current());
  $("stageTime").textContent =
    time(Math.max(0, sec - pageElapsed)) + (target ? " / " + time(target) : "");
  $("stageTime").style.color =
    target && sec - pageElapsed > target ? "#e69561" : "";
  if ($("timer").dataset.last !== String(!!started) + sec) {
    $("timer").dataset.last = String(!!started) + sec;
    $("timer").innerHTML = ic(started ? "pause" : "play") + time(sec);
  }
  $("deadline").textContent = totalPlan
    ? (sec > totalPlan ? "超时 " : "剩余 ") + time(Math.abs(totalPlan - sec))
    : new Date().toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
  $("deadline").style.color = sec > totalPlan && totalPlan ? "#e88553" : "";
}
setInterval(tick, 500);
function protect(mode) {
  dismiss();
  closeMenu();
  confirmed = false;
  if (show) {
    if ($("veil").hidden) hold = !!started;
    pauseClock();
  }
  $("veil").hidden = false;
  let ok = mode === "ready" || mode === "changed";
  let h = {
    ready: "确认观众屏",
    changed: "显示器连接已变化",
    closed: "观众窗口已关闭",
    blocked: "未能打开观众窗口",
  }[mode];
  $("veilBody").innerHTML =
    ic("monitor-check") +
    "<h2>" +
    h +
    "</h2><p>" +
    (ok
      ? "请确认系统处于扩展模式，投影上只显示幻灯片。需要时拖动观众窗口到投影屏，点击全屏。确认后，此屏才会显示讲稿。"
      : mode === "blocked"
        ? "请允许此页面打开弹出窗口，再重试。也可以直接进入单屏排练。"
        : "已隐藏讲稿并暂停计时。可以重新连接观众屏，或继续单屏排练。") +
    '</p><div class="row"><button class="flat" id="cancelShow">返回编辑</button><button class="soft" id="practice">单屏排练</button><button class="dark" id="continueShow">' +
    (ok ? "确认并继续" : "重新打开") +
    "</button></div>";
  click("cancelShow", finish);
  click("practice", () => {
    closeAudience();
    enter();
  });
  click("continueShow", () => {
    if (ok && audience && !audience.closed) enter();
    else displayWindow();
  });
}
function begin(practice = false, first = false) {
  if (loading || !meta) return;
  dismiss();
  closeMenu();
  route = first
    ? visible()[0]
    : current().hidden
      ? meta.order.slice(pos()).find((i) => !meta.pages[i - 1].hidden) ||
        visible()[0]
      : meta.page;
  if (!route) return toast("没有可放映的页面");
  if (document.activeElement?.blur) document.activeElement.blur();
  if (practice) enter();
  else {
    $("veil").hidden = false;
    displayWindow();
  }
}
function enter() {
  let was = show;
  show = true;
  confirmed = true;
  $("veil").hidden = true;
  $("workspace").hidden = true;
  $("presenter").hidden = false;
  $("screen").querySelector("span").textContent = audience
    ? "观众屏"
    : "连接观众屏";
  if (audience)
    try {
      audience.document.getElementById("fs").hidden = true;
    } catch {}
  if (!was) {
    lastSec = pageElapsed = 0;
    elapsed = 0;
    started = 0;
    totalPlan = visible().reduce((s, i) => s + duration(meta.pages[i - 1]), 0);
    black = false;
    $("blackLabel").hidden = true;
    $("black").classList.remove("active");
    renderedID = 0;
    baseImage = prvFrame = null;
    setTool("pointer");
    go(route, true);
    resumeClock();
  } else {
    if (hold) resumeClock();
    sendScreen(true);
  }
  route = null;
  window.focus();
}
function finish() {
  closeMenu();
  dismiss();
  closeAudience();
  show = false;
  route = null;
  confirmed = false;
  $("veil").hidden = true;
  $("workspace").hidden = false;
  $("presenter").hidden = true;
  started = 0;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  renderedID = 0;
  baseImage = prvFrame = null;
  setTool("pointer");
  go(meta.page, true);
}
function liveEdit(on) {
  $("liveNote").hidden = !on;
  $("reading").hidden = on;
  $("showEdit").innerHTML = ic(on ? "check" : "square-pen");
  if (on) {
    $("liveNote").value = current().note;
    $("liveNote").focus();
  } else {
    md($("reading"), current().note);
    totalPlan = visible().reduce((s, i) => s + duration(meta.pages[i - 1]), 0);
  }
}
click("play", () => begin());
click("leave", finish);
click("timer", () => (started ? pauseClock() : resumeClock()));
click("resetTime", () => {
  lastSec = pageElapsed = 0;
  elapsed = 0;
  started = performance.now();
  tick();
});
click("black", blank);
click("showFull", () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : fullScreen(document.documentElement).catch(() =>
        toast("请用浏览器全屏快捷键"),
      ),
);
click("showEdit", () => liveEdit($("liveNote").hidden));
$("reading").ondblclick = () => liveEdit(true);
for (let [id, n] of [
  ["szUp", 2],
  ["szDown", -2],
])
  click(id, () => {
    prefs.showSize = clamp(
      prefs.showSize + n,
      typeOptions.showSize.min,
      typeOptions.showSize.max,
    );
    apply();
  });
async function chooseScreen() {
  if (!window.getScreenDetails) {
    toast("请将观众窗口手动拖至扩展屏");
    return;
  }
  try {
    screenInfo = await window.getScreenDetails();
    screenInfo.onscreenschange = () => {
      selected = null;
      if (audience && !audience.closed) protect("changed");
    };
    modal(
      "选择观众屏",
      '<p>Windows 按 Win + P 选择「扩展」。Mac 请在显示器设置中选择扩展桌面。</p><div id="monitors"></div>',
      [
        [
          "手动拖动窗口",
          () => {
            selected = null;
            dismiss();
            show ? displayWindow() : begin();
          },
        ],
      ],
    );
    for (let [i, s] of [...screenInfo.screens].entries()) {
      let b = document.createElement("button");
      b.className = "soft";
      b.style.cssText =
        "margin-bottom:8px;width:100%;height:44px;overflow:hidden";
      b.textContent =
        (s.label || "显示器 " + (i + 1)) +
        "　" +
        s.width +
        " × " +
        s.height +
        (s === screenInfo.currentScreen ? "（当前）" : "");
      b.onclick = () => {
        selected = s;
        dismiss();
        show ? displayWindow() : begin();
      };
      $("monitors").append(b);
    }
  } catch {
    toast("未获得显示器权限，可直接放映并手动拖窗", 4000);
  }
}
click("screen", (e) =>
  menu(e.currentTarget, [
    ["monitor", audience ? "重新打开观众窗口" : "打开观众窗口", displayWindow],
    ...(window.getScreenDetails
      ? [["monitor-cog", "选择扩展屏", chooseScreen]]
      : []),
    [
      "monitor-off",
      "关闭观众窗口",
      () => {
        closeAudience();
        q("#screen span").textContent = "连接观众屏";
      },
      !audience,
    ],
  ]),
);
click("playOptions", (e) =>
  menu(e.currentTarget, [
    ["play", "从当前页放映", () => begin()],
    ["presentation", "从头放映", () => begin(false, true)],
    ["timer", "单屏排练", () => begin(true)],
    null,
    ...(window.getScreenDetails
      ? [["monitor-cog", "选择观众屏并放映", chooseScreen]]
      : []),
    [
      "monitor",
      "手动放置观众窗口",
      () => {
        selected = null;
        begin();
      },
    ],
  ]),
);

function keys(e, remote = false) {
  if (e.defaultPrevented || e.isComposing || !meta) return;
  let k = e.key.toLowerCase(),
    mod = e.ctrlKey || e.metaKey;
  if ($("modal").open) {
    if (k === "escape") {
      e.preventDefault();
      dismiss();
    }
    return;
  }
  if (!$("menu").hidden) {
    if (k === "escape") {
      e.preventDefault();
      if ($("menu").classList.contains("ink-menu")) $("menu").anchor.focus({ preventScroll: true });
      closeMenu();
    }
    return;
  }
  if (!$("veil").hidden) {
    if (k === "escape") finish();
    return;
  }
  if (mod && k === "s") {
    e.preventDefault();
    if (!show) exportNotes();
    else save();
    return;
  }
  if (!show && mod && k === "o") {
    e.preventDefault();
    pick();
    return;
  }
  if (!show && mod && k === "enter") {
    e.preventDefault();
    begin();
    return;
  }
  if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName)) {
    if (k === "escape") {
      e.preventDefault();
      e.target.blur();
      if (show) liveEdit(false);
      else if (e.target === $("editor")) {
        preview = true;
        noteView();
      }
    }
    if (!show && e.target === $("editor") && mod && ["i", "b"].includes(k)) {
      e.preventDefault();
      format(k === "b" ? 0 : 1);
    }
    return;
  }
  if (
    !remote &&
    e.target?.tagName === "BUTTON" &&
    [" ", "enter"].includes(k) &&
    e.target.matches(":focus-visible")
  )
    return;
  if (mod) {
    if (k === "z" || k === "y") {
      e.preventDefault();
      changeInk(e.shiftKey || k === "y" ? "redo" : "undo");
    } else if (k === "f" && !show) {
      e.preventDefault();
      overview();
    }
    return;
  }
  if (e.altKey) return;
  let action = {
    arrowright: () => step(1),
    pagedown: () => step(1),
    arrowdown: () => step(1),
    " ": () => step(e.shiftKey ? -1 : 1),
    enter: () => step(1),
    arrowleft: () => step(-1),
    arrowup: () => step(-1),
    pageup: () => step(-1),
    backspace: () => step(-1),
    home: () => go((show ? visible() : meta.order)[0]),
    end: () => go((show ? visible() : meta.order).at(-1)),
    g: overview,
    p: () => setTool(tool === "pen" ? "pointer" : "pen"),
    h: () => setTool("marker"),
    e: () => setTool("erase"),
    v: () => setTool("pointer"),
    l: () => show && setTool("laser"),
    b: () => show && blank(),
    ".": () => show && blank(),
    escape: () =>
      show
        ? finish()
        : !preview
          ? endEdit()
          : tool !== "pointer"
            ? setTool("pointer")
            : restoreFocus
              ? focusMode()
              : undefined,
    f: () => !show && focusMode(),
    r: () => !show && begin(true),
    f5: () => !show && begin(false, !e.shiftKey),
  }[k];
  if (action) {
    e.preventDefault();
    action();
  }
}
document.addEventListener("keydown", keys);
function help() {
  modal(
    "使用 Eliune",
    `<p>将 PDF 和可选的 Markdown 讲稿一起拖入窗口。点击右侧讲稿即可编辑，支持加粗、列表和 $…$ 数学公式。</p>
<h3>讲稿排版</h3><p>点讲稿旁的 Aa，用当页内容预览编辑和演讲字号。行距可用左右键每次调整 0.01，用加减按钮每次调整 0.05。松开滑块后自动保存。恢复默认只重置排版。</p>
<h3>准备讲稿</h3><p>在工作台直接粘贴，或点「导入讲稿」。第1页、【第二页】、P.3、Slide 04 等标记对应 PDF 原始页码。也可以用单独一行的 --- 分页，或按同级标题、空行拆分并指定起始页。没有分页的文字默认放入当前页。导入后可在讲稿选项里撤销。可在标题下用 &lt;!-- duration: 30 --&gt; 设定秒数。Beamer 逐步显示的每一帧按实际 PDF 页面处理。拖动缩略图调整顺序，点击缩略图菜单隐藏页面。</p>
<h3>放映与排练</h3><p>先启用扩展桌面，允许弹出窗口，把观众窗口移到投影屏并点击全屏，再回到主屏确认。观众窗口双击可重新进入全屏。无投影时，点「排练」或按 R。拖动课件与讲稿之间的空隙可调整宽度，双击空隙恢复。按 F 隐藏或恢复讲稿和缩略图。</p>
<div class="helpkeys"><span>上一页 / 下一页</span><kbd>← → · PgUp PgDn</kbd><span>从当前页放映</span><kbd>Ctrl / ⌘ Enter</kbd><span>画笔 / 荧光笔 / 橡皮 / 选择</span><kbd>P / H / E / V</kbd><span>激光笔 / 黑屏 / 页面总览</span><kbd>L / B / G</kbd><span>退出放映</span><kbd>Esc</kbd><span>导出讲稿</span><kbd>Ctrl / ⌘ S</kbd></div><p>课件、笔迹和讲稿保存在此浏览器。更换设备前请导出完整项目，Markdown 仅包含讲稿与时长。使用「复制本页」旁的菜单可复制整份讲稿或自定义 AI 提示词。</p><p>Eliune 0.3.1 · PDF.js · KaTeX · Marked · DOMPurify · Lucide</p>`,
    [
      [
        "查看许可",
        () =>
          modal(
            "开源许可",
            '<pre style="white-space:pre-wrap">' + esc(credits) + "</pre>",
          ),
      ],
      ["完成", dismiss, "dark"],
    ],
  );
}
window.addEventListener("resize", closeMenu);
const savedKey = storage.get("last");
const last = savedKey === "demo" ? DEFAULT_DEMO : savedKey === "legacy-demo" ? "demo" : savedKey;
if (last && prefs.remember) {
  const busy = setTimeout(() => {
    if (!meta) toast("正在恢复上次的文稿…", 1400);
  }, 480);
  recent(last).finally(() => clearTimeout(busy));
} else launch();
