// All drawing coordinates use millimetres from the top left of A4.
const pt = 72 / 25.4;
const fontName = "SheetKR";
let ready;
async function font() {
  if (!ready)
    ready = (async () => {
      const response = await fetch("./fonts/SheetSansKR.ttf");
      if (!response.ok) throw Error("한글 글꼴을 불러올 수 없습니다. 온라인에서 다시 열어 주세요.");
      const bytes = await response.arrayBuffer();
      const face = new FontFace(fontName, bytes);
      await face.load();
      document.fonts.add(face);
      return bytes;
    })();
  return ready;
}
export function counts(doc) {
  let n = doc.photos.length;
  if (doc.counts?.length && doc.counts.reduce((a, b) => a + b, 0) === n) return [...doc.counts];
  return split(n, doc.layout);
}
export function split(n, max = 0) {
  if (!n) return [];
  if (max) return Array.from({ length: Math.ceil(n / max) }, (_, i) => Math.min(max, n - max * i));
  if (n <= 4) return [n];
  if (n === 5) return [3, 2];
  if (n === 6) return [3, 3];
  if (n === 9) return [3, 3, 3];
  const list = [];
  while (n > 4) {
    if (n === 5) {
      list.push(3);
      n = 2;
      break;
    }
    list.push(4);
    n -= 4;
  }
  list.push(n);
  return list;
}
export async function loadImage(source) {
  const image = new Image();
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  try {
    await new Promise((ok, bad) => {
      image.onload = ok;
      image.onerror = () =>
        bad(Error("이미지를 읽을 수 없습니다. JPG 또는 PNG로 다시 선택해 주세요."));
      image.src = url;
    });
    return image;
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(url);
  }
}
function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function paint(ctx, img, x, y, w, h, angle = 0) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((angle * Math.PI) / 180);
  if (angle % 180) [w, h] = [h, w];
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();
}
async function jpeg(img, max, quality, rotation = 0) {
  let w = img.naturalWidth,
    h = img.naturalHeight;
  if (rotation % 180) [w, h] = [h, w];
  const scale = Math.min(1, max / Math.max(w, h));
  const c = canvas(w * scale, h * scale),
    ctx = c.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = "high";
  paint(ctx, img, 0, 0, c.width, c.height, rotation);
  try {
    return await new Promise((ok, bad) =>
      c.toBlob(
        (b) => (b ? ok(b) : bad(Error("사진을 변환할 수 없습니다. 더 작은 사진을 선택해 주세요."))),
        "image/jpeg",
        quality,
      ),
    );
  } finally {
    c.width = c.height = 1;
  }
}
// HTMLImageElement decodes EXIF orientation. Re-encoding removes original metadata.
export async function normalize(file, restoring = false) {
  if (/svg/i.test(file.type)) throw Error("벡터 파일은 지원하지 않습니다.");
  const img = await loadImage(file);
  const width = img.naturalWidth,
    height = img.naturalHeight;
  if (!width || !height) throw Error("빈 사진입니다.");
  return {
    blob: restoring ? file : await jpeg(img, 3200, 0.94),
    thumb: await jpeg(img, 840, 0.8),
    width,
    height,
    rotation: 0,
    caption: "",
  };
}
export function stampImage(img, clear = true) {
  const ratio = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = canvas(img.naturalWidth * ratio, img.naturalHeight * ratio),
    ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, c.width, c.height);
  if (clear) {
    const pixels = ctx.getImageData(0, 0, c.width, c.height),
      a = pixels.data;
    let l = c.width,
      t = c.height,
      r = -1,
      b = -1;
    for (let i = 0; i < a.length; i += 4) {
      const low = Math.min(a[i], a[i + 1], a[i + 2]);
      const opacity = Math.min(1, Math.max(0, (238 - low) / 85));
      a[i + 3] *= opacity;
      if (a[i + 3] > 65) {
        const x = (i / 4) % c.width,
          y = Math.floor(i / 4 / c.width);
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x);
        b = Math.max(b, y);
      }
    }
    if (r < l)
      throw Error("도장이 너무 밝습니다. 배경 제거를 해제하거나 진한 이미지를 선택해 주세요.");
    const crop = canvas(r - l + 1, b - t + 1);
    crop.getContext("2d").putImageData(pixels, -l, -t);
    return crop.toDataURL("image/png");
  }
  return c.toDataURL("image/png");
}
const probe = canvas(1, 1).getContext("2d");
function wrap(str, width, size) {
  probe.font = "100px " + fontName;
  let lines = [],
    line = "",
    used = 0;
  for (const ch of str.normalize("NFC").replace(/[\x00-\x1f]/g, " ")) {
    const w = (probe.measureText(ch).width * size) / 100;
    if (used + w > width - 0.6 && line) {
      lines.push(line);
      line = "";
      used = 0;
    }
    line += ch;
    used += w;
  }
  lines.push(line);
  return lines;
}
function contain(w, h, x, y, bw, bh) {
  const k = Math.min(bw / w, bh / h);
  return { x: x + (bw - w * k) / 2, y: y + (bh - h * k) / 2, w: w * k, h: h * k };
}
export async function layout(doc, people, seals) {
  await font();
  const groups = counts(doc);
  if (!groups.length) groups.push(0);
  let start = 0;
  return groups.map((n, index) => {
    const ops = [];
    const box = (x, y, w, h, stroke = 0.25) => ops.push({ type: "box", x, y, w, h, stroke });
    const text = (value, x, y, size, bold = false) =>
      ops.push({ type: "text", value, x, y, size, bold });
    const label = (str, x, y, w, h, size, bold = false) => {
      let lines = wrap(str, w, size);
      while (lines.length * size * 1.34 > h && size > 1.4) {
        size -= 0.15;
        lines = wrap(str, w, size);
      }
      lines.forEach((v, i) =>
        text(v, x, y + (i - (lines.length - 1) / 2) * size * 1.34, size, bold),
      );
    };
    text("사 진 대 지", 105, 27.8, 7.6, true);
    for (const [i, role] of ["owner", "checker"].entries()) {
      const x = 147 + i * 24,
        seal = seals[role],
        name = doc.names ? people[role]?.name : "";
      box(x, 15, 24, 7);
      box(x, 22, 24, 19);
      text(i ? "확인자" : "담당자", x + 12, 18.5, 3.45);
      if (name) label(name, x + 12, seal ? 38.4 : 31.5, 22, seal ? 4.7 : 17, 3.2);
      if (seal) {
        const s = ((name ? 13 : 17) * seal.size) / 100 - 2 * seal.pad;
        ops.push({
          type: "seal",
          source: seal.image,
          ...contain(seal.width, seal.height, x + 12 - s / 2, (name ? 29 : 31.5) - s / 2, s, s),
        });
      }
    }
    const lines = wrap(doc.title || " ", 153, 4.05),
      headerH = Math.max(11, lines.length * 5.45 + 4);
    box(15, 45, 21, headerH);
    box(36, 45, 159, headerH);
    text("건 명", 25.5, 45 + headerH / 2, 3.85, true);
    lines.forEach((line, i) =>
      text(line, 115.5, 45 + headerH / 2 + (i - (lines.length - 1) / 2) * 5.45, 4.05),
    );
    const top = 45 + headerH + 3;
    const bottom = groups.length > 1 || doc.date ? 273 : 282;
    const cols = n === 4 ? 2 : 1,
      rows = Math.max(1, Math.ceil(n / cols));
    const cellW = 180 / cols,
      cellH = (bottom - top) / rows;
    if (!n) {
      box(15, top, 180, bottom - top);
      text("사진을 추가해 주세요", 105, top + (bottom - top) / 2, 4);
    }
    for (let i = 0; i < n; i++) {
      const photo = doc.photos[start + i],
        x = 15 + (i % cols) * cellW,
        y = top + Math.floor(i / cols) * cellH;
      const size = cols === 2 ? 3.45 : 3.8;
      const cap = wrap(photo.caption, cellW - 6, size);
      const ch = Math.max(10, cap.length * size * 1.36 + 4),
        ih = cellH - ch;
      box(x, y, cellW, ih);
      box(x, y + ih, cellW, ch);
      let { width: w, height: h, rotation } = photo;
      if (rotation % 180) [w, h] = [h, w];
      ops.push({ type: "photo", photo, ...contain(w, h, x + 2, y + 2, cellW - 4, ih - 4) });
      cap.forEach((v, k) =>
        text(v, x + cellW / 2, y + ih + ch / 2 + (k - (cap.length - 1) / 2) * size * 1.36, size),
      );
    }
    start += n;
    if (groups.length > 1) text(index + 1 + " / " + groups.length, 105, 279, 3.35);
    if (doc.date) text("작성일  " + doc.date.replaceAll("-", "."), 175, 279, 3.15);
    return ops;
  });
}
function write(ctx, o) {
  ctx.font = o.size + "px " + fontName;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(o.value, o.x, o.y + o.size * 0.38);
  if (o.bold) {
    ctx.lineWidth = o.size * 0.03;
    ctx.strokeText(o.value, o.x, o.y + o.size * 0.38);
  }
}
export async function preview(c, ops, scale = 4) {
  c.width = 210 * scale;
  c.height = 297 * scale;
  const ctx = c.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 210, 297);
  ctx.fillStyle = "black";
  for (const o of ops) {
    if (o.type === "box") {
      ctx.lineWidth = o.stroke;
      ctx.strokeRect(o.x, o.y, o.w, o.h);
    } else if (o.type === "text") write(ctx, o);
    else
      paint(ctx, await loadImage(o.source || o.photo.thumb), o.x, o.y, o.w, o.h, o.photo?.rotation);
  }
}
export const qualities = {
  normal: [176, 0.8, "일반 · 이메일용"],
  high: [300, 0.94, "고화질 · 출력용"],
  small: [100, 0.57, "저용량 · 다량 첨부"],
};
export async function makePDF(doc, people, seals, quality, progress) {
  const pages = await layout(doc, people, seals);
  const pdf = await PDFLib.PDFDocument.create();
  pdf.registerFontkit(window.fontkit);
  const face = await pdf.embedFont(await font(), { subset: true });
  const charset = new Set(face.getCharacterSet());
  const [dpi, q] = qualities[quality],
    stampCache = new Map();
  for (const [i, ops] of pages.entries()) {
    progress?.(i + 1, pages.length);
    const page = pdf.addPage([210 * pt, 297 * pt]);
    for (const o of ops) {
      const { x, y, w, h } = o;
      const bounds = { x: x * pt, y: (297 - y - h) * pt, width: w * pt, height: h * pt };
      if (o.type === "box")
        page.drawRectangle({
          ...bounds,
          borderWidth: o.stroke * pt,
          borderColor: PDFLib.rgb(0, 0, 0),
        });
      else if (o.type === "text") {
        if (!o.value) continue;
        const size = o.size * pt;
        if ([...o.value].every((c) => charset.has(c.codePointAt(0)))) {
          const left = x * pt - face.widthOfTextAtSize(o.value, size) / 2;
          const opts = { x: left, y: (297 - y - o.size * 0.38) * pt, font: face, size };
          page.drawText(o.value, opts);
          if (o.bold) page.drawText(o.value, { ...opts, x: left + size * 0.025 });
        } else {
          // Preserve system-font fallback glyphs without replacing them with missing characters.
          const c = canvas(210 * 12, o.size * 20),
            ctx = c.getContext("2d");
          ctx.scale(12, 12);
          write(ctx, { ...o, x: 105, y: c.height / 24 });
          const img = await pdf.embedPng(c.toDataURL());
          page.drawImage(img, {
            x: (x - 105) * pt,
            y: (297 - y - c.height / 24) * pt,
            width: 210 * pt,
            height: (c.height / 12) * pt,
          });
        }
      } else if (o.type === "seal") {
        if (!stampCache.has(o.source)) stampCache.set(o.source, await pdf.embedPng(o.source));
        page.drawImage(stampCache.get(o.source), bounds);
      } else {
        const img = await loadImage(o.photo.blob);
        const blob = await jpeg(img, (Math.max(w, h) * dpi) / 25.4, q, o.photo.rotation);
        page.drawImage(await pdf.embedJpg(await blob.arrayBuffer()), bounds);
      }
    }
  }
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
