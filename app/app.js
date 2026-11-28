import {
  DEFAULT_TZ, b64EncodeUtf8, b64DecodeUtf8, bytesToB64, makeIso, isoToLocal, nextPostSlots,
  nextStorySlots, genId, newItem, validatePack, mergePack, cropRect, sortByTime, groupByDay,
  timeList, validHm, mediaUrls,
} from "./logic.js";

/* ================= state / config ================= */
const LS = {
  get: (k, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};
const cfg = () => ({
  pat: LS.get("lina_pat").trim(),
  owner: LS.get("lina_owner", "belamri006") || "belamri006",
  brain: LS.get("lina_brain", "lina-brain") || "lina-brain",
  media: LS.get("lina_media", "lina-media") || "lina-media",
});
const DEFAULT_SETTINGS = {
  mode: "dry", timezone: DEFAULT_TZ, post_time: "20:00", story_times: ["10:00", "14:00", "19:00"],
  graph_version: "v23.0", media_base_url: "https://belamri006.github.io/lina-media/media/",
};
const S = { settings: { ...DEFAULT_SETTINGS }, schedule: [], products: [], loaded: false, busy: false };
const tz = () => S.settings.timezone || DEFAULT_TZ;

/* ================= helpers ================= */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let toastTimer;
function toast(msg, kind = "") {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg; t.className = "toast " + kind; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, kind === "err" ? 7000 : 3000);
}

class AppError extends Error {}

function explain(e) {
  if (e instanceof AppError) return e.message;
  if (e && e.name === "TypeError") return "مشكل فالشبكة: تأكد من الإنترنت وعاود جرّب.";
  return "وقع خطأ: " + (e && e.message ? e.message : e);
}
async function guard(fn, okMsg) {
  if (S.busy) return;
  S.busy = true;
  try { const r = await fn(); if (okMsg) toast(okMsg, "ok"); return r; }
  catch (e) { toast(explain(e), "err"); }
  finally { S.busy = false; }
}

/* ================= GitHub API ================= */
async function gh(path, { method = "GET", body } = {}) {
  const { pat } = cfg();
  if (!pat) throw new AppError("ما كاين حتى PAT. مشي للإعدادات وحط الـ GitHub token.");
  let res;
  try {
    res = await fetch("https://api.github.com" + path, {
      method,
      headers: {
        Authorization: "Bearer " + pat,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AppError("مشكل فالشبكة: ما قدرناش نوصلو لـ GitHub. تأكد من الإنترنت.");
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const msg = data && data.message ? data.message : "";
    if (res.status === 401) throw new AppError("الـ PAT ماشي صالح أو سالات صلاحيته (401). بدّلو فالإعدادات.");
    if (res.status === 403) throw new AppError("ما عندكش الصلاحية (403) أو وصلتي للحد ديال الطلبات. " + msg);
    if (res.status === 404) throw new AppError("ما تلقاش (404): تأكد من أسماء الـ repos ومن صلاحيات الـ PAT. " + msg);
    if (res.status === 409) { const e = new AppError("تعارض (409): الملف تبدّل."); e.status = 409; throw e; }
    if (res.status === 422) { const e = new AppError("طلب غير صالح (422): " + msg); e.status = 422; throw e; }
    throw new AppError(`خطأ GitHub (${res.status}): ${msg}`);
  }
  return data;
}
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

async function getFile(repo, path) {
  const { owner } = cfg();
  const d = await gh(`/repos/${owner}/${repo}/contents/${enc(path)}?ref=main`);
  return { sha: d.sha, text: b64DecodeUtf8(d.content || "") };
}
async function putFile(repo, path, b64, message, sha) {
  const { owner } = cfg();
  return gh(`/repos/${owner}/${repo}/contents/${enc(path)}`, {
    method: "PUT", body: { message, content: b64, branch: "main", ...(sha ? { sha } : {}) },
  });
}
// read JSON (default if missing), mutate, write; on 409 refetch & retry once.
async function updateJson(repo, path, fallback, mutate, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let sha, data;
    try {
      const f = await getFile(repo, path);
      sha = f.sha;
      try { data = JSON.parse(f.text); } catch { throw new AppError(`الملف ${path} فيه JSON خاطئ.`); }
    } catch (e) {
      if (e instanceof AppError && /404/.test(e.message) && fallback !== undefined) { data = structuredClone(fallback); sha = undefined; }
      else throw e;
    }
    const next = mutate(data) ?? data;
    try {
      await putFile(repo, path, b64EncodeUtf8(JSON.stringify(next, null, 2) + "\n"), message, sha);
      return next;
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && attempt === 0) continue;
      throw e;
    }
  }
}
async function readJson(repo, path, fallback) {
  try { return JSON.parse((await getFile(repo, path)).text); }
  catch (e) {
    if (e instanceof AppError && /404/.test(e.message) && fallback !== undefined) return fallback;
    throw e;
  }
}
async function uploadImage(file, b64) {
  const { media } = cfg();
  const path = "media/" + file;
  try { await putFile(media, path, b64, "app: add " + file); }
  catch (e) {
    if (e.status === 422 || e.status === 409) {
      const { owner } = cfg();
      const ex = await gh(`/repos/${owner}/${media}/contents/${enc(path)}?ref=main`);
      await putFile(media, path, b64, "app: update " + file, ex.sha);
    } else throw e;
  }
}
async function dispatch(inputs) {
  const { owner, brain } = cfg();
  await gh(`/repos/${owner}/${brain}/actions/workflows/publish.yml/dispatches`, {
    method: "POST", body: { ref: "main", inputs },
  });
}

/* ================= data load/save ================= */
async function loadAll() {
  const { brain } = cfg();
  const [settings, schedule, products] = await Promise.all([
    readJson(brain, "data/settings.json", DEFAULT_SETTINGS),
    readJson(brain, "data/schedule.json", []),
    readJson(brain, "data/products.json", []),
  ]);
  S.settings = { ...DEFAULT_SETTINGS, ...settings };
  S.schedule = Array.isArray(schedule) ? schedule : [];
  S.products = Array.isArray(products) ? products : [];
  S.loaded = true;
}
const saveSchedule = (mutate, msg) =>
  updateJson(cfg().brain, "data/schedule.json", [], mutate, msg).then((n) => { S.schedule = n; });

/* ================= formatting / thumbs ================= */
function fmtDate(iso) {
  try {
    return new Intl.DateTimeFormat("ar-MA-u-nu-latn", { timeZone: tz(), weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  } catch { return iso; }
}
const dayLabel = (ymd) => {
  try { return new Intl.DateTimeFormat("ar-MA-u-nu-latn", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(ymd + "T12:00:00Z")); }
  catch { return ymd; }
};
const STATUS_AR = { pending: "منتظر", published: "تنشر", failed: "فشل", dry_ok: "تجربة OK" };

function thumb(file, cls = "") {
  const { owner, media } = cfg();
  const u = mediaUrls(owner, media, file || "");
  return `<img class="thumb ${cls}" loading="lazy" alt="" src="${esc(u.primary)}" data-fb="${esc(u.fallback)}">`;
}
document.addEventListener("error", (e) => {
  const t = e.target;
  if (t && t.tagName === "IMG" && t.dataset.fb && !t.dataset.tried) { t.dataset.tried = "1"; t.src = t.dataset.fb; }
}, true);

/* ================= tabs ================= */
const TABS = ["home", "import", "schedule", "settings"];
function showTab(name) {
  for (const t of TABS) {
    $("#tab-" + t).classList.toggle("active", t === name);
  }
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  if (name === "settings") renderSettings();
  else if (!cfg().pat) { renderNoPat(name); }
  else if (name === "home") renderHome();
  else if (name === "import") renderImport();
  else if (name === "schedule") renderSchedule();
}
function renderNoPat(name) {
  $("#tab-" + name).innerHTML = `<div class="card"><h2>خاصك PAT</h2><p>باش تخدم التطبيق خاصك تدخل GitHub token فالإعدادات.</p><button class="btn block" id="goSet">⚙️ فتح الإعدادات</button></div>`;
  $("#goSet").onclick = () => showTab("settings");
}
function renderBadge() {
  const b = $("#modeBadge");
  const m = S.loaded ? S.settings.mode : null;
  b.textContent = m === "live" ? "LIVE" : m === "dry" ? "DRY" : "—";
  b.className = "badge " + (m || "");
}

async function refresh(tab) {
  await guard(async () => {
    if (!cfg().pat) return;
    await loadAll();
  });
  renderBadge();
  showTab(tab || currentTab());
}
const currentTab = () => (document.querySelector(".tabbar button.active") || {}).dataset?.tab || "home";

/* ================= HOME ================= */
function itemCard(it, label) {
  if (!it) return `<div class="card"><h3>${label}</h3><div class="empty">ما كاين والو مبرمج</div></div>`;
  return `<div class="card ${it.status === "failed" ? "err" : ""}" data-id="${esc(it.id)}">
    <h3>${label} <span class="chip ${esc(it.status)}">${esc(STATUS_AR[it.status] || it.status)}</span></h3>
    <div class="item">${thumb(it.media)}
      <div class="grow"><div class="meta">${esc(fmtDate(it.publish_at))}</div>
      ${it.type === "post" ? `<div class="cap">${esc(it.caption)}</div>` : ""}
      ${it.error ? `<div class="err-text">⚠️ ${esc(it.error)}</div>` : ""}</div></div>
    <div class="row" style="margin-top:10px">
      <button class="btn sm" data-act="now">🚀 نشر دابا</button>
      <button class="btn sm sec" data-act="edit">✏️ بدّل</button>
      <button class="btn sm danger" data-act="skip">⏭️ دوز</button>
    </div></div>`;
}
const isOpen = (i) => i.status === "pending" || (i.status === "failed" && (i.attempts || 0) < 3);

function renderHome() {
  const el = $("#tab-home");
  const open = sortByTime(S.schedule.filter(isOpen));
  const np = open.find((i) => i.type === "post");
  const ns = open.find((i) => i.type === "story");
  const failed = S.schedule.filter((i) => i.status === "failed");
  const pub = sortByTime(S.schedule.filter((i) => i.status === "published")).reverse().slice(0, 5);
  el.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:10px"><b>الحالة: ${S.settings.mode === "live" ? "LIVE 🔴" : "DRY 🟡"}</b>
      <button class="btn sm sec" id="rf">🔄 تحديث</button></div>
    ${failed.length ? `<div class="card err"><b>⚠️ ${failed.length} ديال العناصر فشلات</b>${failed.slice(0, 3).map((f) => `<div class="err-text">${esc(f.id)}: ${esc(f.error || "")}</div>`).join("")}</div>` : ""}
    ${itemCard(np, "البوست الجاي")}${itemCard(ns, "الستوري الجاي")}
    <div class="card"><h2>آخر المنشورات</h2>
      ${pub.length ? pub.map((p) => `<div class="item" style="margin-bottom:10px">${thumb(p.media, "sm")}<div class="grow"><div>${p.type === "post" ? "📷 بوست" : "⭕ ستوري"}</div><div class="meta">${esc(fmtDate(p.published_at || p.publish_at))}</div>${p.permalink ? `<a class="ltr" href="${esc(p.permalink)}" target="_blank" rel="noopener">فتح فإنستغرام ↗</a>` : ""}</div></div>`).join("") : `<div class="empty">باقي ما تنشر والو</div>`}
    </div>`;
  $("#rf").onclick = () => refresh("home");
  el.querySelectorAll("[data-act]").forEach((b) => {
    b.onclick = () => {
      const id = b.closest("[data-id]").dataset.id;
      const it = S.schedule.find((i) => i.id === id);
      if (!it) return;
      if (b.dataset.act === "now") publishNow(it);
      if (b.dataset.act === "edit") editItem(it);
      if (b.dataset.act === "skip") skipItem(it);
    };
  });
}
async function publishNow(it) {
  if (!confirm("تنشر هاد العنصر دابا؟" + (S.settings.mode === "dry" ? "\n(المود DRY: غادي يتجرّب بلا نشر حقيقي)" : ""))) return;
  await guard(() => dispatch({ item_id: it.id, check_only: "false" }), "تصيفط الطلب. الـ workflow كيخدم (دقيقة تقريباً)، عاود حدّث من بعد.");
}
async function skipItem(it) {
  if (!confirm("تحيّد هاد العنصر من الجدول؟")) return;
  await guard(async () => {
    await saveSchedule((arr) => arr.filter((i) => i.id !== it.id), "app: skip " + it.id);
  }, "تحيّد");
  showTab(currentTab());
}
function editItem(it) {
  const l = isoToLocal(it.publish_at, tz());
  const dlg = $("#dlg");
  dlg.innerHTML = `<h2>✏️ تعديل</h2>
    ${it.type === "post" ? `<label>النص (caption)</label><textarea id="eCap">${esc(it.caption)}</textarea>` : ""}
    <label>النهار</label><input type="date" id="eDay" value="${l.ymd}">
    <label>الساعة</label><input type="time" id="eTime" value="${l.hm}">
    <div class="row" style="margin-top:14px"><button class="btn" id="eSave">حفظ</button><button class="btn sec" id="eCancel">إلغاء</button></div>`;
  dlg.showModal();
  $("#eCancel").onclick = () => dlg.close();
  $("#eSave").onclick = async () => {
    const day = $("#eDay").value, hm = $("#eTime").value;
    if (!day || !validHm(hm)) return toast("النهار أو الساعة ماشي صحيحين", "err");
    const cap = it.type === "post" ? $("#eCap").value : "";
    dlg.close();
    await guard(async () => {
      const iso = makeIso(day, hm, tz());
      await saveSchedule((arr) => {
        const x = arr.find((i) => i.id === it.id);
        if (!x) throw new AppError("العنصر ما بقاش كاين.");
        x.caption = cap; x.publish_at = iso;
        if (x.status === "failed") { x.status = "pending"; x.attempts = 0; x.error = null; }
        return arr;
      }, "app: edit " + it.id);
    }, "تحفظ");
    showTab(currentTab());
  };
}

/* ================= SCHEDULE ================= */
function renderSchedule() {
  const el = $("#tab-schedule");
  const groups = groupByDay(S.schedule, tz());
  el.innerHTML = groups.length ? groups.map(([day, items]) => `<div class="day">${esc(dayLabel(day))}</div>` +
    items.map((it) => `<div class="card" data-id="${esc(it.id)}"><div class="item">${thumb(it.media, "sm")}
      <div class="grow"><div class="row"><b>${it.type === "post" ? "📷 بوست" : "⭕ ستوري"}</b><span>${esc(isoToLocal(it.publish_at, tz()).hm)}</span><span class="chip ${esc(it.status)}">${esc(STATUS_AR[it.status] || it.status)}</span></div>
      ${it.caption ? `<div class="cap meta">${esc(it.caption)}</div>` : ""}${it.error ? `<div class="err-text">${esc(it.error)}</div>` : ""}</div></div>
      <div class="row" style="margin-top:8px"><button class="btn sm sec" data-act="edit">✏️ بدّل</button><button class="btn sm danger" data-act="skip">🗑️ حيّد</button></div></div>`).join("")).join("")
    : `<div class="empty">الجدول خاوي. مشي لـ Import.</div>`;
  el.querySelectorAll("[data-act]").forEach((b) => {
    b.onclick = () => {
      const it = S.schedule.find((i) => i.id === b.closest("[data-id]").dataset.id);
      if (!it) return;
      if (b.dataset.act === "edit") editItem(it); else skipItem(it);
    };
  });
}

/* ================= IMAGES (canvas) ================= */
async function loadBitmap(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* fallback */ }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new AppError("ما قدرناش نقراو الصورة: " + file.name)); im.src = url; });
  } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}
const SIZES = { feed: { w: 1080, h: 1350 }, story: { w: 1080, h: 1920 } };

async function makeVariant(file, variant, overlay) {
  const bmp = await loadBitmap(file);
  const { w, h } = SIZES[variant];
  const sw = bmp.width || bmp.naturalWidth, sh = bmp.height || bmp.naturalHeight;
  const r = cropRect(sw, sh, w / h);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
  if (overlay && (overlay.name || overlay.price)) drawBand(ctx, w, h, overlay);
  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
  if (!blob) throw new AppError("فشل تحويل الصورة.");
  return bytesToB64(new Uint8Array(await blob.arrayBuffer()));
}
function drawBand(ctx, w, h, { name, price }) {
  const bandH = 260, y = h - bandH - 120; // sits above story UI bottom area
  ctx.fillStyle = "rgba(0,0,0,0.58)";
  ctx.fillRect(0, y, w, bandH);
  ctx.fillStyle = "#fff";
  ctx.direction = "rtl"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const font = (px, wt) => `${wt} ${px}px system-ui, "Segoe UI", Tahoma, "Noto Naskh Arabic", Arial, sans-serif`;
  let px = 76;
  ctx.font = font(px, 700);
  while (ctx.measureText(name || "").width > w - 120 && px > 34) { px -= 4; ctx.font = font(px, 700); }
  ctx.fillText(name || "", w / 2, y + (price ? bandH * 0.36 : bandH / 2));
  if (price) {
    ctx.font = font(64, 700);
    ctx.fillStyle = "#ffd3e0";
    ctx.fillText(price, w / 2, y + bandH * 0.74);
  }
}
const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

/* ================= IMPORT ================= */
let pendingFiles = [];
function renderImport() {
  const el = $("#tab-import");
  el.innerHTML = `
  <div class="card"><h2>📸 صور</h2>
    <div class="seg"><label><input type="radio" name="itype" value="post" checked><span>📷 بوست (4:5)</span></label><label><input type="radio" name="itype" value="story"><span>⭕ ستوري (9:16)</span></label></div>
    <label>اختار الصور</label><input type="file" id="imgs" accept="image/*" multiple>
    <div id="imgList"></div>
    <button class="btn block" id="imgGo" style="margin-top:12px" disabled>⬆️ رفع وجدولة</button>
  </div>
  <div class="card"><h2>🛍️ منتج</h2>
    <label>الصورة</label><input type="file" id="pImg" accept="image/*">
    <label>الاسم</label><input id="pName" placeholder="سوار ذهبي">
    <label>الفئة (نص حر)</label><input id="pCat" placeholder="أساور">
    <label>الثمن</label><input id="pPrice" placeholder="199 DH">
    <button class="btn block" id="pGo" style="margin-top:12px">⬆️ إضافة المنتج + ستوري</button>
  </div>
  <div class="card"><h2>📦 Pack</h2>
    <label>ملف pack-YYYY-WW.json</label><input type="file" id="packF" accept=".json,application/json">
    <div id="packInfo" class="meta" style="margin:8px 0"></div>
    <button class="btn block" id="packGo" disabled>➕ إضافة للجدول</button>
  </div>`;
  const list = $("#imgList"), go = $("#imgGo");
  $("#imgs").onchange = (e) => {
    pendingFiles = [...e.target.files];
    list.innerHTML = pendingFiles.map((f, i) => `<div class="pv"><img class="thumb sm" alt="" src="${URL.createObjectURL(f)}"><div class="grow"><div class="meta">${esc(f.name)}</div><textarea data-i="${i}" placeholder="caption (للبوست)"></textarea></div></div>`).join("");
    go.disabled = !pendingFiles.length;
  };
  go.onclick = () => importImages();
  $("#pGo").onclick = () => importProduct();
  let pack = null;
  $("#packF").onchange = async (e) => {
    pack = null; $("#packGo").disabled = true;
    const f = e.target.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const v = validatePack(obj);
      if (!v.ok) { $("#packInfo").innerHTML = `<div class="err-text">${v.errors.map(esc).join("<br>")}</div>`; return; }
      pack = obj;
      $("#packInfo").textContent = `✅ ${obj.week || ""} — ${v.items.length} عنصر${Array.isArray(obj.image_prompts) ? ` — ${obj.image_prompts.length} prompt` : ""}`;
      $("#packGo").disabled = false;
    } catch { $("#packInfo").innerHTML = `<div class="err-text">الملف ماشي JSON صحيح.</div>`; }
  };
  $("#packGo").onclick = () => guard(async () => {
    let res;
    await saveSchedule((arr) => { res = mergePack(arr, pack, S.settings); return res.schedule; }, `app: import pack ${pack.week || ""}`);
    toast(`تزادو ${res.added} وتخطّاو ${res.skipped}. ⚠️ تأكد بلي الصور ديال الـ pack كاينين فـ media/.`, "ok");
    renderBadge();
  });
}

async function importImages() {
  const type = (document.querySelector('input[name="itype"]:checked') || {}).value || "post";
  const caps = [...document.querySelectorAll("#imgList textarea")].map((t) => t.value.trim());
  await guard(async () => {
    const variant = type === "post" ? "feed" : "story";
    const base = stamp();
    const uploaded = [];
    for (let i = 0; i < pendingFiles.length; i++) {
      toast(`رفع ${i + 1}/${pendingFiles.length} ...`);
      const name = `lina_${base}_${String(i + 1).padStart(2, "0")}_${variant}.jpg`;
      await uploadImage(name, await makeVariant(pendingFiles[i], variant));
      uploaded.push({ name, caption: caps[i] || "" });
    }
    let n = 0;
    await saveSchedule((arr) => {
      const slots = type === "post" ? nextPostSlots(arr, uploaded.length, S.settings) : nextStorySlots(arr, uploaded.length, S.settings);
      const out = arr.slice();
      uploaded.forEach((u, i) => {
        const id = genId(out, isoToLocal(slots[i], tz()).ymd, type);
        out.push(newItem({ id, type, media: u.name, caption: u.caption, publish_at: slots[i], source: "manual" }));
        n++;
      });
      return out;
    }, `app: schedule ${uploaded.length} ${type}`);
    pendingFiles = [];
    renderImport();
    toast(`✅ تجدولو ${n} ${type === "post" ? "بوست" : "ستوري"}`, "ok");
  });
}

async function importProduct() {
  const file = $("#pImg").files[0];
  const name = $("#pName").value.trim(), category = $("#pCat").value.trim(), price = $("#pPrice").value.trim();
  if (!file || !name) return toast("خاص الصورة والاسم على الأقل", "err");
  await guard(async () => {
    const pid = "p-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + (Math.floor(Math.random() * 9000) + 1000);
    const imgName = `prod_${pid}_story.jpg`;
    await uploadImage(imgName, await makeVariant(file, "story", { name, price }));
    let storyId;
    await saveSchedule((arr) => {
      const slot = nextStorySlots(arr, 1, S.settings)[0];
      storyId = genId(arr, isoToLocal(slot, tz()).ymd, "story");
      return [...arr, newItem({ id: storyId, type: "story", media: imgName, publish_at: slot, source: "product", product_id: pid })];
    }, "app: product story " + pid);
    await updateJson(cfg().brain, "data/products.json", [], (arr) => {
      arr.push({ id: pid, name, category, price, image: imgName, added_at: new Date().toISOString(), story_item_id: storyId });
      return arr;
    }, "app: add product " + pid);
    renderImport();
    toast("✅ تزاد المنتج وتجدولات الستوري", "ok");
  });
}

/* ================= SETTINGS ================= */
function renderSettings() {
  const c = cfg(), s = S.settings;
  const el = $("#tab-settings");
  el.innerHTML = `
  <div class="card"><h2>🔑 GitHub</h2>
    <label>PAT (fine-grained)</label><input type="password" id="sPat" class="ltr" autocomplete="off" placeholder="github_pat_..." value="${esc(c.pat)}">
    <label>Owner</label><input id="sOwner" class="ltr" value="${esc(c.owner)}">
    <label>Repo brain</label><input id="sBrain" class="ltr" value="${esc(c.brain)}">
    <label>Repo media</label><input id="sMedia" class="ltr" value="${esc(c.media)}">
    <button class="btn block" id="sSaveCfg" style="margin-top:12px">💾 حفظ + تحميل</button>
    <p class="meta">الـ PAT كيتخزن غير فهاد الجهاز وما كيتصيفط إلا لـ api.github.com.</p>
  </div>
  <div class="card"><h2>🎛️ النشر</h2>
    <div class="seg"><label><input type="radio" name="smode" value="dry" ${s.mode !== "live" ? "checked" : ""}><span>DRY (تجربة)</span></label><label><input type="radio" name="smode" value="live" ${s.mode === "live" ? "checked" : ""}><span>LIVE (حقيقي)</span></label></div>
    <label>ساعة البوست</label><input type="time" id="sPost" value="${esc(s.post_time)}">
    <label>ساعات الستوري (مفصولة بفاصلة)</label><input id="sStories" class="ltr" value="${esc((s.story_times || []).join(", "))}">
    <button class="btn block" id="sSaveSet" style="margin-top:12px" ${S.loaded ? "" : "disabled"}>💾 حفظ الإعدادات</button>
    ${S.loaded ? "" : `<p class="meta">دخل الـ PAT أولاً باش تتحمل الإعدادات.</p>`}
  </div>
  <div class="card"><h2>🩺 الفحص</h2>
    <button class="btn block sec" id="sCheck">🩺 فحص (check)</button>
    <p><a id="sRuns" target="_blank" rel="noopener" href="https://github.com/${esc(c.owner)}/${esc(c.brain)}/actions">فتح Actions runs ↗</a></p>
  </div>`;
  $("#sSaveCfg").onclick = async () => {
    LS.set("lina_pat", $("#sPat").value.trim());
    LS.set("lina_owner", $("#sOwner").value.trim() || "belamri006");
    LS.set("lina_brain", $("#sBrain").value.trim() || "lina-brain");
    LS.set("lina_media", $("#sMedia").value.trim() || "lina-media");
    if (!cfg().pat) return toast("حط الـ PAT", "err");
    await refresh("settings");
    if (S.loaded) toast("✅ تحمّل كلشي", "ok");
  };
  $("#sSaveSet").onclick = () => guard(async () => {
    const times = timeList($("#sStories").value);
    const post = $("#sPost").value;
    if (!validHm(post) || !times.length || !times.every(validHm)) throw new AppError("الساعات ماشي صحيحة (الشكل HH:MM).");
    const mode = (document.querySelector('input[name="smode"]:checked') || {}).value || "dry";
    if (mode === "live" && S.settings.mode !== "live" && !confirm("تفعيل LIVE غادي ينشر فعلاً فإنستغرام. متأكد؟")) return;
    const next = await updateJson(cfg().brain, "data/settings.json", DEFAULT_SETTINGS, (d) => ({ ...d, mode, post_time: post, story_times: times }), "app: settings");
    S.settings = { ...DEFAULT_SETTINGS, ...next };
    renderBadge();
  }, "تحفظت الإعدادات");
  $("#sCheck").onclick = () => guard(() => dispatch({ item_id: "", check_only: "true" }), "تصيفط الفحص. شوف النتيجة فـ Actions runs.");
}

/* ================= boot ================= */
function boot() {
  document.querySelectorAll(".tabbar button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  renderBadge();
  if (!cfg().pat) { showTab("settings"); toast("دخل الـ GitHub PAT باش تبدا", ""); }
  else refresh("home");
}
try { boot(); } catch (e) { console.error(e); }
