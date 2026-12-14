import * as db from "./db.js";
import * as pdf from "./pdf.js";
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const app = $("#app"),
  modal = $("#modal"),
  busy = $("#busy");
const h = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const btn = (a, i, t = "", cls = "", id = "") =>
  `<button type="button" data-a="${a}" data-id="${h(id)}" class="${cls}">${i ? icon(i) : ""}${h(t)}</button>`;
const ib = (a, i, title, id = "") =>
  `<button type="button" class="square" title="${title}" aria-label="${title}" data-a="${a}" data-id="${h(id)}">${icon(i)}</button>`;
const input = (id, title, value = "", props = "") =>
  `<label>${title}<input id="${id}" value="${h(value)}" ${props}></label>`;
const ck = (id, title, checked = false) =>
  `<label class="check"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}>${title}</label>`;
const option = (v, t, s) => `<option value="${h(v)}" ${v === s ? "selected" : ""}>${h(t)}</option>`;
const section = (i, title, body) => `<section><h3>${icon(i)}${title}</h3>${body}</section>`;
const heading = (title, back = "home", extra = "") =>
  `<div class="between heading"><div class="row">${ib(back, "ArrowLeft", "뒤로")}<h1>${title}</h1></div>${extra}</div>`;
const foot = (body) => `<footer><div class="dock">${body}</div></footer>`;
const size = (n) => (n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB");
const today = () => {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const defaults = [
  "구입 물품 전체",
  "구입 물품 상세",
  "물품 납품 완료",
  "물품 설치 완료",
  "사업 시행 전",
  "사업 시행 중",
  "사업 시행 후",
  "용역 수행 현장",
  "작업 완료",
  "현장 확인",
  "기타",
];
const roles = { owner: "담당자", checker: "확인자" };
const initial = () => ({
  org: "",
  dept: "",
  email: "",
  people: [],
  titles: [...defaults],
  quality: "normal",
});
let prefs,
  doc,
  screen,
  key,
  seals = {},
  urls = [],
  docs = [],
  page = 0,
  zoom = 1,
  overview = false,
  expanded = false,
  returning = false;
let timer,
  lockTimer,
  renderTimer,
  revision = 0,
  dirty = false,
  saving = Promise.resolve(),
  saveSeq = 0,
  installPrompt,
  replaceAt,
  downloadURL,
  output;
let activePrompt,
  restoreKind,
  lastActivity = Date.now();
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  (modal.open ? modal : document.body).append(el);
  clearTimeout(timer);
  timer = setTimeout(() => (el.hidden = true), 4000);
}
function report(e) {
  if (e?.name === "AbortError") return;
  console.error(e);
  const msg =
    e?.name === "QuotaExceededError"
      ? "저장 공간이 부족합니다. PDF 또는 백업을 저장한 뒤 기기 여유 공간을 확보해 주세요."
      : e?.message && /[가-힣]/.test(e.message)
        ? e.message
        : "처리하지 못했습니다. 파일과 저장 공간, 브라우저 권한을 확인해 주세요.";
  toast(msg);
}
const guard =
  (fn) =>
  async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      report(e);
    }
  };
async function wait(title, fn) {
  busy.textContent = title;
  busy.showModal();
  try {
    return await fn();
  } finally {
    busy.close();
  }
}
busy.oncancel = (e) => e.preventDefault();
function close() {
  const toastEl = $("#toast");
  if (toastEl) document.body.append(toastEl);
  modal.close();
  modal.innerHTML = "";
  modal.className = "";
  if (activePrompt) {
    activePrompt(null);
    activePrompt = null;
  }
  if (downloadURL) {
    URL.revokeObjectURL(downloadURL);
    downloadURL = output = null;
  }
}
function show(title, body, cls = "") {
  close();
  modal.className = cls;
  modal.innerHTML = `<div class="between dialogtitle"><h2>${title}</h2>${ib("close", "X", "닫기")}</div>${body}`;
  modal.showModal();
}
modal.oncancel = (e) => {
  e.preventDefault();
  close();
};
function ask(
  title,
  description,
  {
    pin = false,
    twice = false,
    password = false,
    value = "",
    max = 150,
    action = "확인",
    empty = false,
  } = {},
) {
  show(
    title,
    `<form id="ask"><p>${description}</p>${input("answer", "", value, `autofocus autocomplete="off" maxlength="${pin ? 12 : max}" ${password || pin ? 'type="password"' : ""} ${pin ? 'inputmode="numeric"' : ""}`)}
 ${twice ? input("verify", "한 번 더 입력", "", 'type="password" autocomplete="off" ' + (pin ? 'inputmode="numeric" maxlength="12"' : "")) : ""}
 <div class="actions">${btn("close", null, "취소")}<button class="primary">${action}</button></div></form>`,
  );
  $("#answer").focus();
  return new Promise((resolve) => {
    activePrompt = resolve;
    $("#ask").onsubmit = (e) => {
      e.preventDefault();
      const v = $("#answer").value.trim();
      if (pin && !/^\d{6,12}$/.test(v)) return toast("숫자 6~12자리를 입력해 주세요.");
      if (password && v.length < 10) return toast("암호는 10자 이상 입력해 주세요.");
      if (!v && !empty) return toast("내용을 입력해 주세요.");
      if (twice && v !== $("#verify").value) return toast("입력한 값이 다릅니다.");
      activePrompt = null;
      close();
      resolve(v);
    };
  });
}
function authorize(name) {
  show(
    "확인자 도장 사용 승인",
    `<p><b>${h(doc.title || "건명 미입력")}</b>에 ${h(name)} 님의 도장을 사용합니다.</p>${ck("agreed", "이 문서에 대해 확인자에게 날인 승인을 받았습니다.")}<p class="hint">실제 승인 여부는 사용자가 확인합니다. 전자결재나 전자서명을 대체하지 않습니다.</p><div class="actions">${btn("close", null, "취소")}<button id="allow" class="primary" disabled>승인 확인 후 적용</button></div>`,
  );
  return new Promise((resolve) => {
    activePrompt = resolve;
    $("#agreed").onchange = (e) => ($("#allow").disabled = !e.target.checked);
    $("#allow").onclick = () => {
      activePrompt = null;
      close();
      resolve(true);
    };
  });
}
function clearURLs() {
  urls.forEach((v) => URL.revokeObjectURL(v));
  urls = [];
}
function url(blob) {
  const v = URL.createObjectURL(blob);
  urls.push(v);
  return v;
}
function lock() {
  key = null;
  seals = {};
  if (screen === "settings" || screen === "people") {
    backToDoc = null;
    return home();
  }
  close();
  if (screen === "edit") editor(false);
}
function touch() {
  lastActivity = Date.now();
  clearTimeout(lockTimer);
  if (key)
    lockTimer = setTimeout(() => {
      if (!busy.open) {
        lock();
        toast("보호 정보를 잠갔습니다.");
      } else touch();
    }, 300000);
}
async function unlock(force = false) {
  if (!prefs.pin || (key && !force)) return true;
  const code = await ask("PIN 확인", "보호된 정보에 접근하려면 PIN을 입력해 주세요.", {
    pin: true,
  });
  if (!code) return false;
  return wait("PIN 확인 중…", async () => {
    const k = await db.derive(code, prefs.pin.salt);
    if ((await db.decrypt(k, prefs.pin.check, "check")) !== "ok") return false;
    key = k;
    touch();
    return true;
  });
}
async function commit(next) {
  await db.putPrefs(next);
  prefs = next;
}
async function setPin() {
  if (prefs.pin && !(await unlock(true))) return false;
  const code = await ask(
    "PIN 설정",
    "숫자 6~12자리입니다. 잊으면 도장을 복구할 수 없으므로 별도로 백업하세요.",
    { pin: true, twice: true },
  );
  if (!code) return false;
  return wait("도장 보호 설정 중…", async () => {
    const salt = await db.salt(),
      k = await db.derive(code, salt);
    const people = [];
    for (const p of prefs.people)
      people.push({
        ...p,
        seal: p.seal ? await db.encrypt(k, await db.decrypt(key, p.seal, p.id), p.id) : null,
      });
    await commit({ ...prefs, people, pin: { salt, check: await db.encrypt(k, "ok", "check") } });
    key = k;
    touch();
    toast("PIN을 설정했습니다.");
    return true;
  });
}
function status(msg) {
  if ($("#state")) $("#state").textContent = msg;
}
// Approval is restricted to this exact edit session and document content.
let approved = null;
function proofSnapshot() {
  return JSON.stringify([
    doc.title,
    doc.date,
    doc.layout,
    doc.counts,
    doc.names,
    doc.owner,
    doc.checker,
    doc.photos.map((p) => [p.caption, p.rotation, p.blob.size]),
  ]);
}
function revoke() {
  if (!seals.checker) return;
  delete seals.checker;
  approved = null;
  const b = $('[data-a="apply"][data-id="checker"]');
  if (b) {
    b.classList.remove("chosen");
    b.innerHTML = icon("Stamp") + "도장 적용";
  }
  toast("내용이 바뀌어 확인자 날인을 해제했습니다. 다시 승인을 확인하세요.");
}
function persist() {
  if (seals.checker && approved !== proofSnapshot()) revoke();
  if (!doc) return;
  dirty = true;
  doc.modified = Date.now();
  status("저장 중…");
  const seq = ++saveSeq,
    current = doc;
  // Issue the transaction immediately, including on the last keystroke.
  saving = db.save(current).then(
    () => {
      if (seq === saveSeq) {
        dirty = false;
        status("자동 저장됨");
      }
      return true;
    },
    (e) => {
      if (seq === saveSeq) {
        status("저장 실패 · 다시 저장");
        report(e);
      }
      return false;
    },
  );
  return saving;
}
async function flush() {
  await saving;
  if (dirty && !(await persist())) return false;
  return true;
}
function base(name) {
  screen = name;
  clearURLs();
  close();
  revision++;
  clearTimeout(renderTimer);
  window.scrollTo(0, 0);
  if (name !== "edit") {
    doc = null;
    seals = {};
    dirty = false;
  }
  if (name === "home" || name === "history") {
    key = null;
    returning = false;
  }
}
async function list() {
  docs = (await db.all()).sort((a, b) => b.date.localeCompare(a.date) || b.modified - a.modified);
}
function rows(items, history = false) {
  if (!items.length)
    return `<div class="empty">${icon(history ? "Search" : "FolderClock")}<strong>${history ? "해당하는 작성 내역이 없습니다" : "아직 작성한 사진대지가 없습니다"}</strong><span>${history ? "검색 조건을 확인해 주세요." : "새 사진대지를 작성하면 여기에 표시됩니다."}</span></div>`;
  return items
    .map(
      (d) =>
        `<div class="record"><button class="open" data-a="open" data-id="${d.id}">${d.photos.length ? `<img src="${url(d.photos[0].thumb)}" alt="" style="transform:rotate(${d.photos[0].rotation}deg)">` : icon("FileText")}<span><strong>${h(d.title || "건명 미입력")}</strong><small>${h(d.date?.replaceAll("-", ".") || "날짜 없음")}　·　사진 ${d.photos.length}장</small></span></button>${history ? ib("copy", "Copy", "복제", d.id) + ib("remove", "Trash2", "삭제", d.id) : ib("open", "ChevronRight", "열기", d.id)}</div>`,
    )
    .join("");
}
async function home() {
  if (
    !(await flush()) &&
    !confirm("저장에 실패했습니다. 마지막 저장 이후 변경 사항을 버리고 나갈까요?")
  )
    return;
  base("home");
  await list();
  app.innerHTML = `<div class="home">
 <div class="hero"><div><div class="kicker">${icon("Camera")} 스마트 사진대지</div>
 <h1>사진을 담아<br>한 번에 PDF로</h1>
 ${btn("new", "Plus", "새 사진대지 작성", "mint")}</div><img src="assets/papers.svg" alt=""></div>
 <nav>${[
   ["history", "History", "작성 내역", "문서 검색과 편집"],
   ["people", "UsersRound", "담당자 및 확인자 관리", "성명과 도장 등록"],
   ["settings", "Settings", "환경설정", "제목 관리와 백업"],
 ]
   .map(
     ([a, i, t, d]) =>
       `<button data-a="${a}"><i>${icon(i)}</i><span>${t}<small>${d}</small></span>${icon("ChevronRight")}</button>`,
   )
   .join("")}</nav>
 <div class="between recent"><h2>최근 작성한 사진대지</h2>${btn("history", "ChevronRight", "전체 보기", "link reverse")}</div><section class="records">${rows(docs.slice(0, 5))}</section>
 <p class="privacy">${icon("ShieldCheck")} 사진과 도장은 이 기기의 브라우저에 저장됩니다.</p></div>`;
}
async function historyView() {
  if (
    !(await flush()) &&
    !confirm("저장에 실패했습니다. 마지막 저장 이후 변경 사항을 버리고 나갈까요?")
  )
    return;
  base("history");
  await list();
  app.innerHTML =
    heading("작성 내역", "home", btn("new", "Plus", "새 문서", "primary")) +
    `<section><div class="fields">${input("search", "건명 검색", "", 'placeholder="건명 입력" type="search"')}<div class="two">${input("from", "시작일", "", 'type="date"')}${input("to", "종료일", "", 'type="date"')}</div></div></section><div class="between recent"><h2 id="total"></h2>${btn("deleteAll", "Trash2", "전체 삭제", "link danger")}</div><section class="records" id="records"></section>`;
  const filter = () => {
    clearURLs();
    const from = $("#from").value,
      to = $("#to").value;
    const result = docs.filter(
      (d) =>
        d.title.toLowerCase().includes($("#search").value.trim().toLowerCase()) &&
        (!from || d.date >= from) &&
        (!to || (d.date && d.date <= to)),
    );
    $("#total").textContent = "총 " + result.length + "건";
    $("#records").innerHTML = rows(result, true);
  };
  $$(".fields input").forEach((el) => (el.oninput = filter));
  filter();
}
const person = (role) => prefs.people.find((p) => p.id === doc[role] && p.role === role);
const selected = () => ({ owner: person("owner"), checker: person("checker") });
async function start(id) {
  docs = [];
  const fromHistory = screen === "history";
  base("edit");
  returning = fromHistory;
  doc = id
    ? await db.read(id)
    : {
        id: db.uid(),
        title: "",
        date: today(),
        layout: 0,
        counts: [],
        photos: [],
        names: true,
        owner: prefs.owner || "",
        checker: prefs.checker || "",
        modified: Date.now(),
      };
  if (!doc) return home();
  page = 0;
  zoom = 1;
  overview = expanded = false;
  seals = {};
  key = null;
  editor();
}
function roleField(role) {
  const p = person(role);
  return `<div><label>${roles[role]}<select id="${role}">${option("", "선택 안 함", doc[role])}${prefs.people
    .filter((p) => p.role === role)
    .map((p) => option(p.id, p.name, doc[role]))
    .join("")}</select></label>
 <button data-a="apply" data-id="${role}" class="sealbtn ${seals[role] ? "chosen" : ""}" ${p?.seal ? "" : "disabled"}>${icon(seals[role] ? "CircleCheck" : "Stamp")}${seals[role] ? "날인 해제" : p?.seal ? "도장 적용" : "도장 없음"}</button></div>`;
}
function editor(reset = false) {
  const scroll = window.scrollY;
  clearURLs();
  screen = "edit";
  app.innerHTML =
    heading(
      "사진대지 작성",
      returning ? "history" : "home",
      '<button class="link" id="state" data-a="save">' +
        (dirty ? "다시 저장" : doc.photos.length || doc.title ? "자동 저장됨" : "자동 저장") +
        "</button>",
    ) +
    `<div class="workspace ${expanded ? "expanded" : ""}"><div class="formpane">
 <section><div class="between"><h3>${icon("FileText")}기본 정보</h3></div>
 ${input("title", "건명 <em>*</em>", doc.title, 'maxlength="160" placeholder="예) 사무용 물품 구입"')}
 <div class="two">${input("date", "작성일", doc.date, 'type="date"')}<label>페이지당 사진 수<select id="layout">${[0, 2, 3, 4].map((n) => option(n, n ? n + "장" : "자동 배치", doc.layout)).join("")}</select></label></div>
 </section>
 <section class="photosection"><div class="between"><h3>${icon("Images")}사진 <b>${doc.photos.length}장</b></h3>${doc.photos.length ? btn("batch", "Pencil", "제목 일괄 입력", "link") : ""}</div>
 <div class="two add">${btn("camera", "Camera", "직접 촬영", "primary")}${btn("gallery", "ImagePlus", "사진첩")}</div>
 <div id="photos">${cards()}</div></section>
 <section><div class="between"><h3>${icon("Stamp")}날인</h3>${btn("people", "UsersRound", "등록·관리", "link")}</div>
 <div class="two">${roleField("owner")}${roleField("checker")}</div>
 ${ck("names", "날인란에 성명 표시", doc.names)}
 <p class="hint">도장 없이도 출력할 수 있습니다. 확인자 도장은 사용 승인을 받은 후 적용하세요.</p></section>
 </div>
 <aside id="proof"><div class="between"><h3>${icon("Eye")}A4 미리보기</h3><div class="row">${ib("out", "ZoomOut", "축소")}${ib("in", "ZoomIn", "확대")}${btn("overview", null, overview ? "한 쪽" : "전체", "compact")}</div></div>
 <div id="paper"></div><div id="paging"></div></aside></div>
 ${foot(btn("preview", "Eye", expanded ? "편집으로" : "미리보기", "mobile") + btn("save", "Save", "저장", "desktop") + btn("pdf", "FileDown", "PDF 만들기", "primary"))}`;
  $("#title").oninput = (e) => {
    doc.title = e.target.value;
    changed();
  };
  $("#date").oninput = (e) => {
    doc.date = e.target.value;
    changed();
  };
  $("#layout").onchange = (e) => {
    doc.layout = +e.target.value;
    doc.counts = [];
    page = 0;
    changed();
  };
  $("#names").onchange = (e) => {
    doc.names = e.target.checked;
    changed();
  };
  for (const role in roles)
    $("#" + role).onchange = (e) => {
      doc[role] = e.target.value;
      delete seals[role];
      persist();
      editor();
    };
  $$(".caption").forEach(
    (el, i) =>
      (el.oninput = () => {
        doc.photos[i].caption = el.value;
        page = pageFor(i);
        changed();
      }),
  );
  drag();
  draw();
  window.scrollTo(0, reset ? 0 : scroll);
}
function cards() {
  return (
    doc.photos
      .map(
        (p, i) => `<article data-index="${i}">
 <div class="between"><div class="row"><button class="grip square" aria-label="끌어서 순서 변경">${icon("GripVertical")}</button><b>사진 ${i + 1}</b></div><div class="row tools">${ib("up", "ArrowUp", "위로", i)}${ib("down", "ArrowDown", "아래로", i)}${ib("replace", "RefreshCw", "교체", i)}${ib("delete", "Trash2", "삭제", i)}</div></div>
 <button class="photo" data-a="zoom" data-id="${i}"><img loading="lazy" src="${url(p.thumb)}" alt="사진 ${i + 1} 확대" style="transform:rotate(${p.rotation}deg);width:${p.rotation % 180 ? "176px" : "100%"}">${icon("ZoomIn")}</button>
 <div class="row captionrow"><input class="caption" aria-label="사진 ${i + 1} 제목" maxlength="150" value="${h(p.caption)}" placeholder="사진 제목 입력">${btn("titles", "ListFilter", "자주 쓰는 제목", "compact", i)}</div>
 <div class="row turns">${btn("left", "RotateCcw", "왼쪽 90°", "link", i)}${btn("right", "RotateCw", "오른쪽 90°", "link", i)}</div>
 </article>`,
      )
      .join("") || '<p class="hint center">여러 장을 한 번에 선택할 수 있습니다.</p>'
  );
}
const pageFor = (i) => {
  let sum = 0;
  return Math.max(
    0,
    pdf.counts(doc).findIndex((v) => (sum += v) > i),
  );
};
function drag() {
  $$(".grip").forEach((g, i) => {
    g.onpointerdown = (e) => {
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      let target = i;
      const clear = () => {
        $$("article").forEach((el) => el.classList.remove("over"));
      };
      g.onpointermove = (ev) => {
        if (ev.clientY > innerHeight - 80) window.scrollBy(0, 20);
        if (ev.clientY < 80) window.scrollBy(0, -20);
        const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("article");
        if (t) {
          clear();
          t.classList.add("over");
          target = +t.dataset.index;
        }
      };
      g.onpointerup = () => {
        clear();
        g.onpointermove = null;
        move(i, target);
      };
      g.onpointercancel = () => {
        clear();
        g.onpointermove = null;
      };
    };
  });
}
function move(i, j) {
  if (j < 0 || j >= doc.photos.length || i === j) return;
  revoke();
  doc.photos.splice(j, 0, doc.photos.splice(i, 1)[0]);
  page = pageFor(j);
  persist();
  editor();
  $$("article")[j].scrollIntoView({ block: "center" });
}
function changed() {
  persist();
  clearTimeout(renderTimer);
  renderTimer = setTimeout(draw, 160);
}
const draw = guard(async () => {
  const rev = ++revision,
    pan = $("#paper");
  if (!pan) return;
  const groups = pdf.counts(doc);
  page = Math.max(0, Math.min(page, groups.length - 1));
  const remaining = doc.photos.length - groups.slice(0, page).reduce((a, b) => a + b, 0);
  $("#paging").innerHTML =
    `<div class="between"><div class="row">${ib("prev", "ChevronLeft", "앞 페이지")}<strong>${page + 1} / ${groups.length || 1}</strong>${ib("next", "ChevronRight", "다음 페이지")}</div>${remaining ? `<label class="row">이 쪽<select id="per">${Array.from({ length: Math.min(4, remaining) }, (_, i) => option(i + 1, i + 1 + "장", groups[page])).join("")}</select></label>` : ""}</div>${doc.counts.length ? btn("resetLayout", "RotateCcw", "수동 배치 초기화", "link") : ""}`;
  if ($("#per"))
    $("#per").onchange = (e) => {
      const n = +e.target.value;
      doc.counts = [...groups.slice(0, page), n, ...pdf.split(remaining - n, doc.layout)];
      changed();
    };
  const pages = await pdf.layout(doc, selected(), seals);
  if (rev !== revision) return;
  const nodes = [];
  for (let i = 0; i < pages.length; i++) {
    if (!overview && i !== page) continue;
    const c = document.createElement("canvas");
    c.style.width = zoom * 100 + "%";
    c.dataset.page = i;
    await pdf.preview(c, pages[i], overview ? 2 : zoom > 1 ? 6 : 4);
    if (rev !== revision) return;
    c.onclick = () => {
      if (overview) {
        page = i;
        overview = false;
        draw();
      } else {
        zoom = zoom > 1 ? 1 : 1.5;
        draw();
      }
    };
    nodes.push(c);
  }
  pan.replaceChildren(...nodes);
});
let backToDoc = null;
async function manage() {
  if (!(await flush()) || !(await unlock())) return;
  if (screen === "edit") {
    backToDoc = { doc, returning };
  }
  peopleView();
}
function peopleView() {
  base("people");
  touch();
  app.innerHTML =
    heading("담당자 및 확인자 관리", backToDoc ? "resume" : "home") +
    section(
      "UsersRound",
      "공통 정보",
      `<form id="orgform" class="stack"><div class="two">${input("org", "소속 기관명", prefs.org, 'maxlength="50" placeholder="예) 횡성군"')}${input("dept", "부서명", prefs.dept, 'maxlength="50" placeholder="예) 공근면"')}</div>${input("email", "기본 수신 이메일", prefs.email, 'type="email" placeholder="name@example.com"')}<button class="primary">공통 정보 저장</button></form>`,
    ) +
    Object.entries(roles)
      .map(([role, t]) =>
        section(
          "UserRound",
          t,
          `<div class="people">${prefs.people
            .filter((p) => p.role === role)
            .map(
              (p) =>
                `<div class="between person"><div><strong>${h(p.name)}</strong> ${prefs[role] === p.id ? '<b class="badge">기본</b>' : ""}<small>${p.seal ? "도장 등록됨" : "도장 없음"}</small></div><div class="row">${prefs[role] === p.id ? "" : btn("default", null, "기본 지정", "compact", p.id)}${ib("person", "Pencil", "수정", p.id)}${ib("delperson", "Trash2", "삭제", p.id)}</div></div>`,
            )
            .join("")}</div>${btn("person", "Plus", t + " 등록", "wide", role)}`,
        ),
      )
      .join("") +
    '<p class="hint">도장은 PIN을 설정한 후 암호화해 저장합니다. 등록된 이미지는 공식 전자결재 또는 전자서명을 대체하지 않습니다.</p>';
  $("#orgform").onsubmit = guard(async (e) => {
    e.preventDefault();
    await commit({
      ...prefs,
      org: $("#org").value.trim(),
      dept: $("#dept").value.trim(),
      email: $("#email").value.trim(),
    });
    toast("공통 정보를 저장했습니다.");
  });
}
async function personForm(id) {
  const old = prefs.people.find((p) => p.id === id),
    role = old?.role || id;
  let seal = old?.seal ? await db.decrypt(key, old.seal, old.id) : null;
  let source = seal?.raw || null,
    processed = seal?.image || null,
    img = source ? await pdf.loadImage(source) : null;
  show(
    roles[role] + (old ? " 수정" : " 등록"),
    `<form id="personForm" class="stack">
 ${input("name", "성명", old?.name, 'required maxlength="16" placeholder="성명 입력"')}
 ${ck("default", "기본 " + roles[role] + "로 지정", old ? prefs[role] === id : !prefs[role])}
 <div class="between"><strong>도장 이미지</strong>${btn("clearStamp", "Trash2", "이미지 제거", "link danger")}</div>
 <div class="two"><label class="file">${icon("Camera")}촬영<input hidden type="file" accept="image/*" capture="environment" id="takeStamp"></label><label class="file">${icon("Images")}사진첩<input hidden type="file" accept="image/jpeg,image/png" id="chooseStamp"></label></div>
 <div id="stampBox" ${seal ? "" : "hidden"}>
 <div class="two samples"><div>원본<img id="raw" alt="등록 전"></div><div>적용 결과<div class="checker"><img id="result" alt="처리 후"></div></div></div>
 ${ck("clearWhite", "흰 배경과 바깥 여백 제거", seal?.clear ?? true)}
 <label>크기 <output id="sz"></output><input type="range" min="50" max="100" id="scale" value="${seal?.size ?? 95}"></label>
 <label>추가 여백 <output id="pd"></output><input type="range" min="0" max="2" step=".25" id="pad" value="${seal?.pad ?? 0}"></label>
 </div>
 <p class="hint">흰 종이에 찍은 도장만 가까이 촬영해 주세요. 도장 등록에는 PIN이 필요합니다.</p>
 <button class="primary">저장</button></form>`,
  );
  const resize = () => {
    const s = +$("#scale").value,
      p = +$("#pad").value;
    $("#sz").textContent = s + "%";
    $("#pd").textContent = p + " mm";
    $("#result").style.width = $("#result").style.height = s - (p * 200) / 13 + "px";
  };
  const redraw = () => {
    $("#stampBox").hidden = !source;
    if (!source) return;
    $("#raw").src = source;
    try {
      processed = pdf.stampImage(img, $("#clearWhite").checked);
    } catch (e) {
      $("#clearWhite").checked = false;
      processed = source;
      report(e);
    }
    $("#result").src = processed;
    resize();
  };
  $("#clearWhite").onchange = redraw;
  $("#pad").oninput = $("#scale").oninput = resize;
  for (const el of [$("#takeStamp"), $("#chooseStamp")])
    el.onchange = guard(async () => {
      const file = el.files[0];
      if (!file) return;
      if (!/^image\/(png|jpe?g)$/i.test(file.type))
        throw Error("도장은 PNG, JPG, JPEG 파일만 등록할 수 있습니다.");
      const raw = pdf.stampImage(await pdf.loadImage(file), false);
      img = await pdf.loadImage(raw);
      source = raw;
      redraw();
      el.value = "";
    });
  $('[data-a="clearStamp"]').onclick = () => {
    if (source && confirm("이 도장 이미지를 제거할까요? 저장 후 반영됩니다.")) {
      source = processed = img = null;
      redraw();
    }
  };
  redraw();
  $("#personForm").onsubmit = guard(async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim(),
      def = $("#default").checked;
    if (!name) return toast("성명을 입력해 주세요.");
    const pid = old?.id || db.uid();
    if (source) {
      const image = await pdf.loadImage(processed);
      seal = {
        raw: source,
        image: processed,
        clear: $("#clearWhite").checked,
        size: +$("#scale").value,
        pad: +$("#pad").value,
        width: image.naturalWidth,
        height: image.naturalHeight,
      };
      if (!prefs.pin && !(await setPin())) return;
    } else seal = null;
    const p = { id: pid, name, role, seal: seal ? await db.encrypt(key, seal, pid) : null };
    const next = { ...prefs, people: [...prefs.people.filter((v) => v.id !== pid), p] };
    if (def) next[role] = pid;
    else if (next[role] === pid) next[role] = "";
    await commit(next);
    peopleView();
    toast("저장했습니다.");
  });
}
async function applySeal(role) {
  const p = person(role);
  if (seals[role]) delete seals[role];
  else {
    if (!p?.seal || !(await unlock())) return;
    if (role === "checker") {
      if (!doc.title.trim() || !doc.photos.length)
        return toast("건명과 사진을 추가한 뒤 승인을 확인해 주세요.");
      if (!(await authorize(p.name))) return;
    }
    seals[role] = await db.decrypt(key, p.seal, p.id);
    if (role === "checker") approved = proofSnapshot();
  }
  editor();
}
const qualitySelect = (id = "quality") =>
  `<label>PDF 화질<select id="${id}">${Object.entries(pdf.qualities)
    .map(([v, q]) => option(v, q[2], prefs.quality))
    .join("")}</select></label>`;
async function settings() {
  if (!(await unlock())) return;
  base("settings");
  touch();
  const stat = await navigator.storage?.estimate?.().catch(() => null);
  app.innerHTML =
    heading("환경설정") +
    section(
      "SlidersHorizontal",
      "출력 설정",
      qualitySelect() + '<p class="hint">문서별로 PDF 생성 직전에도 바꿀 수 있습니다.</p>',
    ) +
    section(
      "ListFilter",
      "자주 쓰는 사진 제목",
      `<div class="tags">${prefs.titles.map((v, i) => `<div class="between"><span>${h(v)}</span><div class="row">${ib("editTitle", "Pencil", "제목 수정", i)}${ib("delTitle", "Trash2", "제목 삭제", i)}</div></div>`).join("")}</div>${btn("editTitle", "Plus", "제목 추가", "wide")}`,
    ) +
    section(
      "Lock",
      "PIN 보호",
      `<p>환경설정 및 인물 관리 ${prefs.pin ? "보호 중" : "잠금 해제 상태"}</p><div class="actions">${btn("pin", "KeyRound", prefs.pin ? "PIN 변경" : "PIN 설정")}${prefs.pin ? btn("lock", "Lock", "지금 잠그기") : ""}</div><p class="hint">PIN은 평문으로 저장하지 않습니다. 도장만 암호화하며 사진, 성명과 작성 내역은 기기를 사용하는 사람이 볼 수 있습니다. 기기 잠금도 설정하세요.</p>`,
    ) +
    section(
      "HardDrive",
      "백업 및 복원",
      `<p>${stat ? "이 사이트 사용량 약 " + size(stat.usage) + " / " + size(stat.quota) : "기기 내부 저장소"}</p>
 <p class="hint">공간 부족이나 브라우저 데이터 삭제 시 자료가 사라질 수 있습니다. 일반 백업은 암호화되지 않으며 사진과 문서 내용만 포함합니다. 복원하면 기존 자료에 추가됩니다.</p>
 <div class="two">${btn("backup", "Download", "문서 백업")}${btn("restore", "Upload", "문서 복원")}</div>
 <p class="hint">인물 및 도장 백업은 별도 암호로 보호합니다. 암호를 잊으면 복원할 수 없습니다.</p><div class="two">${btn("sealBackup", "Download", "도장 백업")}${btn("sealRestore", "Upload", "도장 복원")}</div>`,
    ) +
    section(
      "Shield",
      "개인정보 관리",
      `<p class="hint">삭제 후에는 앱에서 복구할 수 없습니다. 별도로 저장한 PDF와 백업 파일은 직접 관리해 주세요.</p><div class="stack">${btn("clearSeals", "Stamp", "모든 도장 삭제", "danger")}${btn("wipe", "Trash2", "앱 데이터 전체 삭제", "danger")}</div>`,
    ) +
    section(
      "Smartphone",
      "앱 정보",
      `<p id="offlineState">오프라인 준비 확인 중</p><div class="two">${btn("install", "Smartphone", "설치 안내")}${btn("update", "RefreshCw", "업데이트 확인")}</div><p class="hint">스마트 사진대지 1.0.0 · 등록 도장은 공식 전자결재 또는 전자서명을 대체하지 않습니다. 기관 보안 기준을 확인하세요.</p>`,
    );
  $("#quality").onchange = guard(async (e) => {
    await commit({ ...prefs, quality: e.target.value });
    toast("기본 화질을 변경했습니다.");
  });
  const reg = await navigator.serviceWorker?.getRegistration();
  if ($("#offlineState"))
    $("#offlineState").textContent = reg?.active
      ? "오프라인 사용 준비 완료"
      : "오프라인 설치가 완료되지 않았습니다. 온라인에서 다시 실행해 주세요.";
}
function download(file, name) {
  const a = document.createElement("a"),
    link = URL.createObjectURL(file);
  a.href = link;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(link), 60000);
}
async function sealBackup() {
  if (!prefs.people.length) return toast("등록된 인물이 없습니다.");
  const secret = await ask(
    "인물·도장 백업",
    "새 백업 암호를 10자 이상 입력하세요. PIN과 다른 암호를 권장합니다.",
    { password: true, twice: true },
  );
  if (!secret) return;
  const salt = await db.salt(),
    k = await db.derive(secret, salt),
    people = [];
  for (const p of prefs.people)
    people.push({
      name: p.name,
      role: p.role,
      seal: p.seal ? await db.decrypt(key, p.seal, p.id) : null,
    });
  const box = await db.encrypt(k, people, "SmartSeals1");
  download(new Blob([JSON.stringify({ kind: "SmartSeals1", salt, box })]), today() + ".seals");
}
async function sealRestore(file) {
  const data = JSON.parse(await file.text());
  if (data.kind !== "SmartSeals1") throw Error("도장 백업 파일을 선택해 주세요.");
  const secret = await ask("도장 복원", "백업할 때 지정한 암호를 입력하세요.", { password: true });
  if (!secret) return;
  const items = await db.decrypt(await db.derive(secret, data.salt), data.box, "SmartSeals1");
  if (!prefs.pin && !(await setPin())) return;
  const people = [...prefs.people];
  for (const item of items) {
    const { role, name, seal } = item,
      id = db.uid();
    if (!["checker", "owner"].includes(role) || typeof name !== "string" || name.length > 16)
      throw Error("인물 정보가 올바르지 않습니다.");
    if (seal) {
      if (
        ![seal.raw, seal.image].every((v) => /^data:image\/png;base64,/.test(v)) ||
        !Number.isFinite(seal.pad) ||
        !Number.isFinite(seal.size) ||
        seal.size < 50 ||
        seal.size > 100 ||
        seal.pad < 0 ||
        seal.pad > 2
      )
        throw Error("도장 정보가 올바르지 않습니다.");
      const img = await pdf.loadImage(seal.image);
      seal.width = img.naturalWidth;
      seal.height = img.naturalHeight;
    }
    people.push({ id, role, name, seal: seal ? await db.encrypt(key, seal, id) : null });
  }
  await commit({ ...prefs, people });
  toast(items.length + "명을 추가했습니다. 기본 인물을 다시 지정하세요.");
}
$("#restore").onchange = guard(async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !confirm("백업 자료를 추가할까요? 같은 자료를 다시 복원하면 중복됩니다.")) return;
  if (restoreKind === "seals") return sealRestore(file);
  const n = await wait("문서 복원 중…", () => db.restore(file, pdf.normalize));
  toast(n + "건을 복원했습니다. 담당자와 확인자는 다시 선택하세요.");
});
function fileName(s) {
  return (
    s
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
      .trim()
      .replace(/\.pdf$/i, "")
      .slice(0, 80) + ".pdf"
  );
}
function pdfDialog() {
  if (!doc.title.trim()) {
    $("#title").scrollIntoView({ block: "center" });
    $("#title").focus();
    return toast("건명을 입력해 주세요.");
  }
  if (!doc.photos.length) {
    $(".photosection").scrollIntoView({ block: "center" });
    return toast("사진을 한 장 이상 추가해 주세요.");
  }
  const name = fileName(
    (doc.date || today()).replaceAll("-", "") + "_" + doc.title.trim().slice(0, 56) + "_사진대지",
  );
  show(
    "PDF 만들기",
    `<form class="stack" id="export">${input("filename", "파일명", name, 'maxlength="84" required')}${qualitySelect("pdfquality")}
 <div class="note">A4 세로 · ${pdf.counts(doc).join(" + ")}장 · 총 ${pdf.counts(doc).length}쪽<br>날인　${
   Object.keys(seals)
     .map((k) => roles[k])
     .join(", ") || "없음"
 }</div>
 <button class="primary">${icon("FileDown")}PDF 생성</button></form>`,
  );
  $("#export").onsubmit = guard(async (e) => {
    e.preventDefault();
    const quality = $("#pdfquality").value,
      name = fileName($("#filename").value);
    if (name === ".pdf") return toast("파일명을 입력해 주세요.");
    close();
    const blob = await wait("PDF 생성 중…", () =>
      pdf.makePDF(
        doc,
        selected(),
        seals,
        quality,
        (i, n) => (busy.textContent = "PDF 생성 중　" + i + " / " + n + "쪽"),
      ),
    );
    const file = new File([blob], name, { type: "application/pdf" });
    let can = false;
    try {
      can = !!(navigator.share && navigator.canShare?.({ files: [file] }));
    } catch {}
    show(
      "PDF 완성",
      `<div class="stack"><div class="note"><strong>${h(name)}</strong><br>${size(blob.size)} · A4 ${pdf.counts(doc).length}쪽</div>
 <div class="two">${btn("download", "Download", "PDF 저장", "primary")}${btn("openPDF", "ExternalLink", "열기")}</div>
 ${can ? btn("share", "Share2", "다른 앱으로 공유") : ""}
 <h3>${icon("Mail")}이메일 보내기</h3>
 ${input("recipient", "수신자", prefs.email, 'type="email" placeholder="이메일 주소"')}
 ${input("subject", "제목", doc.title.trim() + " 사진대지 송부")}
 <label>본문<textarea id="body" rows="5">안녕하세요.\n\n관련 사진대지를 첨부하여 송부드립니다.\n\n감사합니다.</textarea></label>
 ${navigator.onLine ? "" : '<p class="danger">오프라인입니다. 연결 후 메일을 전송하세요.</p>'}
 ${can ? btn("shareMail", "Mail", "PDF 첨부 공유 · 메일 앱 선택", "primary") + '<p class="hint">공유 창에서 메일 앱을 선택하고 수신자를 직접 입력해 주세요. 앱에 따라 제목과 본문 전달이 달라질 수 있습니다.</p>' : '<p class="hint">이 브라우저는 파일 공유를 지원하지 않습니다.</p>'}
 ${btn("mail", "Mail", "메일 작성 · 직접 첨부")}
 <p class="hint">직접 첨부 시 PDF를 먼저 저장하고 메일 앱에서 파일을 추가하세요. 보내기 전에 수신자, 제목, 첨부파일을 확인하세요.</p></div>`,
    );
    output = file;
    downloadURL = URL.createObjectURL(file);
  });
}
async function send(action) {
  const mail = action !== "share",
    to = $("#recipient"),
    subject = $("#subject").value,
    body = $("#body").value;
  if (mail && !navigator.onLine) return toast("인터넷 연결 후 이메일을 보내 주세요.");
  if (mail && !to.reportValidity()) return;
  if (action === "mail") {
    if (confirm("저장한 PDF를 메일에 직접 첨부해야 합니다. 메일 앱을 열까요?"))
      location.href =
        "mailto:" +
        encodeURIComponent(to.value) +
        "?subject=" +
        encodeURIComponent(subject) +
        "&body=" +
        encodeURIComponent(body);
    return;
  }
  try {
    await navigator.share({
      files: [output],
      title: mail ? subject : output.name,
      ...(mail ? { text: body } : {}),
    });
  } catch (e) {
    if (e.name !== "AbortError") toast("공유할 수 없습니다. 파일을 저장한 후 직접 첨부해 주세요.");
  }
}
async function attach(files, index) {
  if (!files.length || !doc) return;
  let added = 0,
    errors = 0;
  await wait("사진 처리 중…", async () => {
    for (const [i, file] of files.entries()) {
      busy.textContent = "사진 처리 중　" + (i + 1) + " / " + files.length;
      try {
        const item = await pdf.normalize(file);
        revoke();
        if (index != null) {
          item.caption = doc.photos[index].caption;
          doc.photos[index] = item;
        } else {
          doc.photos.push(item);
          doc.counts = [];
        }
        added++;
        if (!(await persist())) break;
      } catch (e) {
        console.warn(e);
        errors++;
      }
    }
  });
  if (added) {
    page = pageFor(index ?? doc.photos.length - added);
    editor();
  }
  if (errors) toast(errors + "장을 읽지 못했습니다. JPG 또는 PNG로 변환해 주세요.");
  else if (dirty) toast("저장 공간을 확인하세요. 아직 기기에 저장되지 않았습니다.");
}
for (const id of ["gallery", "camera", "replace"])
  $("#" + id).onchange = guard(async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (!files.length) return;
    if (id === "camera") {
      const img = await pdf.loadImage(files[0]);
      show(
        "촬영 사진 확인",
        `<div id="shot"></div><div class="two">${btn("retake", "Camera", "재촬영")}${btn("use", "Check", "사진 사용", "primary")}</div>${btn("more", "Plus", "사용 후 계속 촬영", "wide")}`,
      );
      $("#shot").append(img);
      for (const a of ["retake", "use", "more"])
        $('[data-a="' + a + '"]').onclick = guard(async (ev) => {
          ev.stopPropagation();
          close();
          if (a === "retake") return $("#camera").click();
          if (a === "more") $("#camera").click();
          await attach(files);
        });
    } else await attach(files, id === "replace" ? replaceAt : null);
  });
function install() {
  show(
    "홈 화면에 설치",
    `<div class="stack">${installPrompt ? btn("prompt", "Download", "이 기기에 설치", "primary") : ""}
 <h3>안드로이드 · Chrome</h3><p>오른쪽 위 ⋮ 메뉴에서 ‘홈 화면에 추가’ 또는 ‘설치 및 바로가기 만들기’를 누르고 설치를 선택하세요.</p>
 <h3>아이폰 · Safari</h3><p>공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 선택하세요. ‘웹 앱으로 열기’가 보이면 켜고 추가하세요.</p>
 <div class="note">설치한 앱을 온라인에서 한 번 실행하세요. 환경설정에서 오프라인 준비 완료를 확인한 뒤 사용하세요. 브라우저와 설치 앱의 저장 공간이 다를 수 있습니다.</div></div>`,
  );
}
async function action(a, id) {
  const i = +id;
  switch (a) {
    case "home":
      backToDoc = null;
      return home();
    case "close":
      return close();
    case "new":
      return start();
    case "open":
      return start(id);
    case "history":
      return historyView();
    case "copy": {
      const d = await db.read(id);
      d.title = (d.title + " (복사본)").slice(0, 160);
      d.id = db.uid();
      d.date = today();
      d.modified = Date.now();
      await db.save(d);
      await historyView();
      return toast("문서를 복제했습니다.");
    }
    case "remove":
    case "deleteAll":
      if (
        confirm(
          a === "remove"
            ? "이 사진대지를 삭제할까요?"
            : "검색 결과와 관계없이 모든 작성 내역을 삭제할까요?",
        )
      ) {
        await db.remove(id);
        await historyView();
      }
      return;
    case "camera":
    case "gallery":
      return $("#" + a).click();
    case "replace":
      replaceAt = i;
      return $("#replace").click();
    case "up":
    case "down":
      return move(i, i + (a === "up" ? -1 : 1));
    case "left":
    case "right":
      doc.photos[i].rotation = (doc.photos[i].rotation + (a === "left" ? 270 : 90)) % 360;
      page = pageFor(i);
      persist();
      return editor();
    case "delete":
      if (confirm("사진 " + (i + 1) + "을 문서에서 삭제할까요?")) {
        doc.photos.splice(i, 1);
        doc.counts = [];
        persist();
        editor();
      }
      return;
    case "zoom": {
      show(
        "사진 " + (i + 1) + " 확대",
        `<div class="zoomphoto"></div><p class="center">사진을 눌러 확대하거나 축소하세요.</p>`,
        "large",
      );
      const photo = doc.photos[i],
        img = await pdf.loadImage(photo.blob);
      const c = document.createElement("canvas");
      c.width = photo.rotation % 180 ? img.height : img.width;
      c.height = photo.rotation % 180 ? img.width : img.height;
      const ctx = c.getContext("2d");
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate((photo.rotation * Math.PI) / 180);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      c.onclick = () => c.classList.toggle("big");
      $(".zoomphoto")?.append(c);
      return;
    }
    case "batch": {
      const title = await ask("제목 일괄 입력", "모든 사진 제목을 입력한 내용으로 바꿉니다.", {
        empty: true,
        action: "일괄 적용",
      });
      if (title !== null) {
        doc.photos.forEach((p) => (p.caption = title));
        persist();
        editor();
      }
      return;
    }
    case "titles":
      return show(
        "자주 쓰는 제목",
        `<div class="chips">${prefs.titles.map((v, j) => btn("pick", null, v, "", i + "-" + j)).join("") || "환경설정에서 제목을 추가해 주세요."}</div>`,
      );
    case "pick": {
      const [n, j] = id.split("-").map(Number);
      doc.photos[n].caption = prefs.titles[j];
      page = pageFor(n);
      close();
      persist();
      editor();
      return;
    }
    case "save":
      if (await persist()) toast("작성 내역에 저장했습니다.");
      return;
    case "preview":
      expanded = !expanded;
      if (expanded) {
        page = 0;
        zoom = 1;
      }
      $(".workspace").classList.toggle("expanded", expanded);
      $('[data-a="preview"]').innerHTML =
        icon(expanded ? "Pencil" : "Eye") + (expanded ? "편집으로" : "미리보기");
      if (expanded) $("#proof").scrollIntoView({ block: "start" });
      else scrollTo(0, 0);
      return draw();
    case "in":
    case "out":
      zoom = Math.min(3, Math.max(0.5, zoom + (a === "in" ? 0.25 : -0.25)));
      return draw();
    case "overview":
      overview = !overview;
      return editor();
    case "prev":
    case "next":
      page += a === "prev" ? -1 : 1;
      overview = false;
      return editor();
    case "resetLayout":
      doc.counts = [];
      changed();
      return;
    case "people":
      return manage();
    case "resume": {
      const b = backToDoc;
      backToDoc = null;
      doc = b.doc;
      returning = b.returning;
      for (const role in roles) if (!person(role)) doc[role] = prefs[role] || "";
      key = null;
      if (doc.title || doc.photos.length) persist();
      editor(true);
      return;
    }
    case "apply":
      return applySeal(id);
    case "person":
      return personForm(id);
    case "default":
      await commit({ ...prefs, [prefs.people.find((p) => p.id === id).role]: id });
      return peopleView();
    case "delperson":
      if (confirm("등록 정보와 도장을 삭제할까요? 기존 문서에서 이 인물의 연결도 해제됩니다.")) {
        const next = { ...prefs, people: prefs.people.filter((p) => p.id !== id) };
        for (const r in roles) if (next[r] === id) next[r] = "";
        await commit(next);
        peopleView();
      }
      return;
    case "settings":
      return settings();
    case "editTitle":
    case "delTitle": {
      const titles = [...prefs.titles];
      if (a === "delTitle") {
        if (!confirm("이 제목을 삭제할까요?")) return;
        titles.splice(i, 1);
      } else {
        const value = await ask("사진 제목 관리", "자주 사용하는 제목을 입력하세요.", {
          value: id === "" ? "" : titles[i],
        });
        if (!value) return;
        titles[id === "" ? titles.length : i] = value;
      }
      await commit({ ...prefs, titles });
      return settings();
    }
    case "pin":
      if (await setPin()) await settings();
      return;
    case "lock":
      return lock();
    case "backup":
      return download(await wait("백업 준비 중…", db.backup), today() + ".sheets");
    case "sealBackup":
      return sealBackup();
    case "restore":
    case "sealRestore":
      restoreKind = a === "restore" ? "sheets" : "seals";
      $("#restore").accept = "." + restoreKind;
      return $("#restore").click();
    case "clearSeals":
      if (confirm("저장된 모든 도장을 삭제할까요? 성명과 문서는 유지됩니다.")) {
        await commit({ ...prefs, people: prefs.people.map((p) => ({ ...p, seal: null })) });
        toast("도장을 삭제했습니다.");
      }
      return;
    case "wipe":
      if (
        confirm("문서, 사진, 도장, PIN, 설정을 모두 삭제할까요?") &&
        (await ask("전체 삭제", "계속하려면 “전체삭제”를 입력하세요.")) === "전체삭제"
      ) {
        await db.wipe();
        prefs = initial();
        return home();
      }
      return;
    case "pdf":
      return pdfDialog();
    case "download":
      return download(output, output.name);
    case "openPDF": {
      const link = document.createElement("a");
      link.href = downloadURL;
      link.target = "_blank";
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      return;
    }
    case "share":
    case "shareMail":
    case "mail":
      return send(a);
    case "install":
      return install();
    case "prompt":
      await installPrompt.prompt();
      installPrompt = null;
      return close();
    case "update": {
      if (!navigator.onLine) return toast("온라인에서 다시 확인해 주세요.");
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg) return toast("HTTPS로 접속해 오프라인 설치를 완료해 주세요.");
      await reg.update();
      if (!reg.waiting && !reg.installing) toast("사용 가능한 새 버전이 없습니다.");
      return;
    }
    case "reload": {
      if (!(await flush())) return;
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.waiting) {
        navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), {
          once: true,
        });
        reg.waiting.postMessage("apply");
      } else location.reload();
      return;
    }
  }
}
document.addEventListener(
  "click",
  guard(async (e) => {
    const b = e.target.closest("button[data-a]");
    if (b && !b.disabled) await action(b.dataset.a, b.dataset.id || "");
  }),
);
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
});
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, touch);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && dirty) persist();
  if (!document.hidden && key && Date.now() - lastActivity >= 300000 && !busy.open) lock();
});
window.addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});
function network() {
  $("#net").innerHTML =
    icon(navigator.onLine ? "ShieldCheck" : "WifiOff") +
    (navigator.onLine ? "기기 내 저장" : "오프라인");
}
async function register() {
  if (!navigator.serviceWorker) return toast("이 브라우저는 오프라인 설치를 지원하지 않습니다.");
  const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  const notify = () => {
    $("#updates").hidden = false;
    $("#updates").innerHTML =
      "새 버전이 있습니다. " + btn("reload", "RefreshCw", "저장 후 업데이트", "compact");
  };
  if (reg.waiting) notify();
  reg.onupdatefound = () => {
    const worker = reg.installing;
    worker.onstatechange = () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) notify();
    };
  };
}
async function boot() {
  network();
  window.addEventListener("online", network);
  window.addEventListener("offline", network);
  $("#install").innerHTML = icon("Smartphone") + "앱 설치";
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone)
    $("#install").hidden = true;
  try {
    if (!isSecureContext || location.protocol === "file:")
      throw Error("설치 안내에 따라 HTTPS 또는 localhost 주소에서 실행해 주세요.");
    await db.openDB();
    prefs = (await db.getPrefs()) || initial();
    await home();
    register().catch(() => toast("오프라인 저장에 실패했습니다. 연결과 저장 공간을 확인하세요."));
  } catch (e) {
    console.error(e);
    app.innerHTML =
      "<section><h2>앱을 열 수 없습니다</h2><p>" +
      h(
        e.message && /[가-힣]/.test(e.message)
          ? e.message
          : "브라우저의 사이트 저장 권한과 사용 가능한 공간을 확인해 주세요.",
      ) +
      "</p></section>";
  }
}
boot();
