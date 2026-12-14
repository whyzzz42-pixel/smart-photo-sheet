// A separate database per deployment path. Photos are immutable Blobs in each document.
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
let db;
export function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("smart-sheet:" + new URL("./", location.href).pathname, 1);
    req.onupgradeneeded = () => {
      for (const store of ["docs", "prefs"]) req.result.createObjectStore(store);
    };
    req.onsuccess = () => {
      db = req.result;
      db.onversionchange = () => db.close();
      resolve();
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Error("다른 창의 사진대지를 닫고 다시 실행해 주세요."));
  });
}
function run(name, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    let request;
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(tx.error || Error("기기에 저장하지 못했습니다."));
    try {
      request = work(tx.objectStore(name));
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
export const all = () => run("docs", "readonly", (s) => s.getAll());
export const read = (id) => run("docs", "readonly", (s) => s.get(id));
export const save = (doc) => run("docs", "readwrite", (s) => s.put(doc, doc.id));
export const remove = (id) => run("docs", "readwrite", (s) => (id ? s.delete(id) : s.clear()));
export const getPrefs = () => run("prefs", "readonly", (s) => s.get("settings"));
export const putPrefs = (p) => run("prefs", "readwrite", (s) => s.put(p, "settings"));
export async function wipe() {
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["prefs", "docs"], "readwrite");
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    for (const n of ["docs", "prefs"]) tx.objectStore(n).clear();
  });
}
export const uid = () => crypto.randomUUID();
export function dataURL(file) {
  return new Promise((resolve, reject) => {
    let r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const base64 = async (bytes) => (await dataURL(new Blob([bytes]))).split(",")[1];
const bytes = (str) => Uint8Array.from(atob(str), (s) => s.charCodeAt(0));
export const salt = () => base64(random(16));
export async function derive(secret, salt) {
  const input = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: bytes(salt), iterations: 600000, hash: "SHA-256" },
    input,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encrypt(key, value, context) {
  const iv = random(12);
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return { iv: await base64(iv), data: await base64(data) };
}
export async function decrypt(key, box, context) {
  try {
    const ab = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(box.iv), additionalData: encoder.encode(context) },
      key,
      bytes(box.data),
    );
    return JSON.parse(decoder.decode(ab));
  } catch {
    throw Error("PIN 또는 백업 암호가 틀리거나 저장 자료가 손상되었습니다.");
  }
}
// Versioned, length-prefixed manifest and sequential JPEG blobs. No account or stamp data.
export async function backup() {
  const parts = [];
  const docs = (await all()).map(({ title, date, layout, counts, photos, modified }) => ({
    title,
    date,
    layout,
    counts,
    modified,
    photos: photos.map(({ caption, rotation, blob }) => {
      parts.push(blob);
      return { caption, rotation, size: blob.size };
    }),
  }));
  const meta = encoder.encode(JSON.stringify({ kind: "SmartSheets1", docs }));
  const header = new DataView(new ArrayBuffer(4));
  header.setUint32(0, meta.length);
  return new Blob([header, meta, ...parts], { type: "application/octet-stream" });
}
export async function restore(file, normalize) {
  const valid = (v) => {
    if (!v) throw Error("사진대지 백업 파일이 잘못되었거나 손상되었습니다.");
  };
  const n = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0);
  valid(n > 0 && n < 16000000 && n <= file.size - 4);
  const meta = JSON.parse(await file.slice(4, n + 4).text());
  let at = 4 + n;
  valid(meta.kind === "SmartSheets1" && Array.isArray(meta.docs));
  let docs = [];
  for (const d of meta.docs) {
    valid(
      typeof d.title === "string" &&
        d.title.length <= 160 &&
        typeof d.date === "string" &&
        /^(\d{4}-\d\d-\d\d)?$/.test(d.date) &&
        [0, 2, 3, 4].includes(d.layout) &&
        Array.isArray(d.photos),
    );
    let doc = {
      id: uid(),
      title: d.title,
      date: d.date,
      modified: Number(d.modified) || Date.now(),
      layout: d.layout,
      counts: [],
      photos: [],
      names: true,
      owner: "",
      checker: "",
    };
    if (
      Array.isArray(d.counts) &&
      d.counts.every((v) => Number.isInteger(v) && v > 0 && v <= 4) &&
      d.counts.reduce((a, b) => a + b, 0) === d.photos.length
    )
      doc.counts = d.counts;
    for (const p of d.photos) {
      valid(
        typeof p.caption === "string" &&
          p.caption.length <= 150 &&
          [0, 90, 180, 270].includes(p.rotation) &&
          Number.isSafeInteger(p.size) &&
          p.size > 0 &&
          at + p.size <= file.size,
      );
      const blob = file.slice(at, at + p.size, "image/jpeg");
      at += p.size;
      const sig = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      valid(sig[0] === 255 && sig[1] === 216);
      doc.photos.push({
        ...(await normalize(blob, true)),
        caption: p.caption,
        rotation: p.rotation,
      });
    }
    docs.push(doc);
  }
  valid(at === file.size);
  await run("docs", "readwrite", (s) => {
    for (const d of docs) s.add(d, d.id);
  });
  return docs.length;
}
