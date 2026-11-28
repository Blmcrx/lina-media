// Pure functions (no DOM, no network). Imported by app.js and by the node tests.

export const DEFAULT_TZ = "Africa/Casablanca";

/* ---------- base64 / UTF-8 ---------- */
export function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  return bytesToB64(bytes);
}
export function b64DecodeUtf8(b64) {
  const clean = String(b64).replace(/\s/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}
export function bytesToB64(bytes) {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

/* ---------- time zone helpers ---------- */
const pad = (n) => String(n).padStart(2, "0");

// Wall-clock parts of an instant in a given tz.
export function tzParts(date, tz = DEFAULT_TZ) {
  const dt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const o = {};
  for (const p of dt.formatToParts(date)) if (p.type !== "literal") o[p.type] = parseInt(p.value, 10);
  return o; // year, month, day, hour, minute, second
}

// Offset (minutes, east positive) of tz at the given instant.
export function tzOffsetMinutes(date, tz = DEFAULT_TZ) {
  const p = tzParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

export function offsetString(mins) {
  const sign = mins < 0 ? "-" : "+";
  const a = Math.abs(mins);
  return `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

// "YYYY-MM-DD" + "HH:MM" wall time in tz -> ISO string with offset.
export function makeIso(ymd, hm, tz = DEFAULT_TZ) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, mi] = hm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi, 0);
  let off = tzOffsetMinutes(new Date(guess), tz);
  let utc = guess - off * 60000;
  const off2 = tzOffsetMinutes(new Date(utc), tz);
  if (off2 !== off) { off = off2; utc = guess - off * 60000; }
  return `${ymd}T${pad(h)}:${pad(mi)}:00${offsetString(off)}`;
}

// ISO -> {ymd, hm} in tz
export function isoToLocal(iso, tz = DEFAULT_TZ) {
  const p = tzParts(new Date(iso), tz);
  return { ymd: `${p.year}-${pad(p.month)}-${pad(p.day)}`, hm: `${pad(p.hour)}:${pad(p.minute)}` };
}

export function todayYmd(now = new Date(), tz = DEFAULT_TZ) {
  const p = tzParts(now, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/* ---------- slot filling ---------- */
// n free days for posts (one post per day at post_time), starting tomorrow.
export function nextPostSlots(schedule, n, settings, now = new Date()) {
  const tz = settings.timezone || DEFAULT_TZ;
  const hm = settings.post_time || "20:00";
  const taken = new Set(
    schedule.filter((i) => i.type === "post").map((i) => isoToLocal(i.publish_at, tz).ymd)
  );
  const out = [];
  let day = addDays(todayYmd(now, tz), 1);
  for (let guard = 0; out.length < n && guard < 3650; guard++, day = addDays(day, 1)) {
    if (taken.has(day)) continue;
    out.push(makeIso(day, hm, tz));
  }
  return out;
}

// n free story slots (story_times per day), starting tomorrow.
export function nextStorySlots(schedule, n, settings, now = new Date()) {
  const tz = settings.timezone || DEFAULT_TZ;
  const times = [...(settings.story_times && settings.story_times.length ? settings.story_times : ["10:00", "14:00", "19:00"])].sort();
  const taken = new Set(
    schedule.filter((i) => i.type === "story").map((i) => {
      const l = isoToLocal(i.publish_at, tz);
      return `${l.ymd} ${l.hm}`;
    })
  );
  const out = [];
  let day = addDays(todayYmd(now, tz), 1);
  for (let guard = 0; out.length < n && guard < 3650; guard++, day = addDays(day, 1)) {
    for (const hm of times) {
      if (out.length >= n) break;
      if (taken.has(`${day} ${hm}`)) continue;
      out.push(makeIso(day, hm, tz));
    }
  }
  return out;
}

/* ---------- ids ---------- */
export function genId(schedule, ymd, type) {
  const ids = new Set(schedule.map((i) => i.id));
  let k = 1;
  while (ids.has(`${ymd}-${type}-${k}`)) k++;
  return `${ymd}-${type}-${k}`;
}

export function newItem(fields) {
  return {
    id: fields.id,
    type: fields.type,
    media: fields.media,
    caption: fields.type === "post" ? (fields.caption || "") : "",
    publish_at: fields.publish_at,
    source: fields.source || "manual",
    product_id: fields.product_id ?? null,
    status: "pending",
    attempts: 0,
    ig_media_id: null,
    permalink: null,
    published_at: null,
    error: null,
  };
}

/* ---------- pack validation / merge ---------- */
export function validatePack(pack) {
  const errors = [];
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) {
    return { ok: false, errors: ["الملف ماشي pack صحيح (خاص يكون object)"], items: [] };
  }
  if (!Array.isArray(pack.items) || pack.items.length === 0) {
    errors.push("حقل items خاص يكون لائحة وما تكونش خاوية");
  }
  (pack.items || []).forEach((it, idx) => {
    const n = idx + 1;
    if (!it || typeof it !== "object") { errors.push(`العنصر ${n}: ماشي object`); return; }
    if (it.type !== "post" && it.type !== "story") errors.push(`العنصر ${n}: type خاص يكون post أو story`);
    if (typeof it.media !== "string" || !it.media.trim()) errors.push(`العنصر ${n}: media ناقص`);
    else if (/[\\/]/.test(it.media)) errors.push(`العنصر ${n}: media خاص يكون اسم ملف فقط`);
    if (it.publish_at != null && (typeof it.publish_at !== "string" || Number.isNaN(Date.parse(it.publish_at)))) {
      errors.push(`العنصر ${n}: publish_at ماشي تاريخ ISO صحيح`);
    }
    if (it.caption != null && typeof it.caption !== "string") errors.push(`العنصر ${n}: caption خاص يكون نص`);
  });
  if (pack.image_prompts != null && !Array.isArray(pack.image_prompts)) {
    errors.push("image_prompts خاص يكون لائحة");
  }
  return { ok: errors.length === 0, errors, items: errors.length ? [] : pack.items };
}

// Appends valid pack items to schedule (copy). Skips duplicate ids and media+publish_at.
export function mergePack(schedule, pack, settings, now = new Date()) {
  const tz = settings.timezone || DEFAULT_TZ;
  const out = schedule.slice();
  const sig = (m, iso) => `${m}|${new Date(iso).getTime()}`;
  const seenSig = new Set(out.map((i) => sig(i.media, i.publish_at)));
  const seenId = new Set(out.map((i) => i.id));
  let added = 0, skipped = 0;
  for (const it of pack.items) {
    let iso = it.publish_at;
    if (!iso) {
      const slots = it.type === "post" ? nextPostSlots(out, 1, settings, now) : nextStorySlots(out, 1, settings, now);
      iso = slots[0];
    }
    if ((it.id && seenId.has(it.id)) || seenSig.has(sig(it.media, iso))) { skipped++; continue; }
    const id = it.id || genId(out, isoToLocal(iso, tz).ymd, it.type);
    const item = newItem({ id, type: it.type, media: it.media, caption: it.caption, publish_at: iso, source: "pack" });
    out.push(item);
    seenId.add(id);
    seenSig.add(sig(item.media, item.publish_at));
    added++;
  }
  return { schedule: out, added, skipped };
}

/* ---------- misc ---------- */
// Centered crop rectangle of a src (sw x sh) to aspect ratio w/h.
export function cropRect(sw, sh, ratio) {
  let cw = sw, ch = sh;
  if (sw / sh > ratio) cw = Math.round(sh * ratio); // wider: crop width
  else ch = Math.round(sw / ratio);                  // narrower: crop height
  return { sx: Math.round((sw - cw) / 2), sy: Math.round((sh - ch) / 2), sw: cw, sh: ch };
}

export function sortByTime(items) {
  return items.slice().sort((a, b) => new Date(a.publish_at) - new Date(b.publish_at));
}

export function groupByDay(items, tz = DEFAULT_TZ) {
  const m = new Map();
  for (const it of sortByTime(items)) {
    const k = isoToLocal(it.publish_at, tz).ymd;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return [...m.entries()];
}

export function timeList(str) {
  return String(str).split(/[,\s،]+/).map((s) => s.trim()).filter(Boolean);
}
export function validHm(s) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(s); }

export function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function mediaUrls(owner, mediaRepo, file) {
  return {
    primary: `https://${owner}.github.io/${mediaRepo}/media/${encodeURIComponent(file)}`,
    fallback: `https://raw.githubusercontent.com/${owner}/${mediaRepo}/main/media/${encodeURIComponent(file)}`,
  };
}
