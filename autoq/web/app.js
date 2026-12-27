// 화면. 계산은 logic.js, 저장과 스포티파이는 server.py가 맡는다.
import { cut, camelot, secs, clock, order, sheet, mix as mixTips, parse } from "/logic.js";

const $ = (s) => document.querySelector(s);
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt()};`);
const say = (m = "") => ($("#msg").textContent = m);
const token = $("meta[name=autoq-token]").content;

const FIELDS = [
  ["bpm", "BPM"], ["key", "키"], ["energy", "에너지 1~5"], ["drop", "드롭 마디"], ["brk", "브레이크 마디"],
  ["drop2", "두 번째 드롭 마디"], ["outro", "아웃트로 마디"], ["vocal", "보컬 마디"], ["first", "첫 박 (초)"],
];
const LIMIT = { bpm: [40, 250], energy: [1, 5] };
const DEMO = parse(
  "가상 아티스트 1 - 새벽 신호 | 122 | 8A | 5:10\n가상 아티스트 2 - 유리 도시 | 124 | 9A | 4:32\n" +
  "가상 아티스트 3 - 붉은 계단 | 126 | 3B | 3:28\n가상 아티스트 4 - 마지막 역 | 140 | 9A | 3:50",
).map((t, i) => ({ ...t, uri: `demo:${i}` }));

let S = { tracks: {}, mixes: {} }; // 서버에 저장된 상태
let page = "mix"; // mix, get, settings
let mixId = null, sel = null, past = [], found = [], playlists = null, busy = false, waiting = null;

async function api(name, args = {}) {
  let r;
  try {
    r = await fetch(`/api/${name}`, { method: "POST", headers: { "X-AutoQ": token }, body: JSON.stringify(args) });
  } catch {
    throw new Error("앱과 연결이 끊겼어요. AutoQ를 닫고 다시 열어 주세요.");
  }
  const d = await r.json();
  if (!r.ok) throw new Error(d?.error || "앱에 문제가 생겼어요.");
  return d;
}

const mix = () => S.mixes[mixId];
const isDemo = () => mixId === "demo";
const tracks = () => (mix()?.order || []).map((u) => S.tracks[u]);
const current = () => S.tracks[sel];

async function refresh() {
  const demo = S.mixes.demo;
  const demoTracks = Object.fromEntries(DEMO.map((t) => [t.uri, S.tracks[t.uri] || t]));
  S = await api("state");
  if (demo && isDemo()) {
    S.mixes.demo = demo;
    Object.assign(S.tracks, demoTracks);
  }
  if (!mix()) mixId = Object.values(S.mixes).sort((a, b) => b.added - a.added)[0]?.id || null;
  if (!mix()?.order.includes(sel)) sel = mix()?.order[0] || null;
}

// ---------- 그리기 ----------
function draw() {
  const all = Object.values(S.mixes).sort((a, b) => b.added - a.added);
  $("#mixes").innerHTML = all.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("");
  $("#mixes").hidden = !all.length;
  $("#mixes").value = mixId;
  if (page === "settings" || (!S.clientId && !mix())) view.innerHTML = settingsView();
  else if (page === "get" || !mix()) view.innerHTML = getView();
  else {
    view.innerHTML = mixView();
    drawList();
    drawDetail();
  }
}

function settingsView() {
  const login = S.loggedIn
    ? `<p>${esc(S.user)} 계정에 연결되어 있어요.</p><button data-do="logout">연결 끊기</button>`
    : `<p>누르면 브라우저에서 스포티파이 로그인 화면이 열려요.</p><button class="go" data-do="login" ${S.clientId ? "" : "disabled"}>스포티파이 로그인</button>`;
  return `<div class="narrow"><h2>${S.clientId ? "설정" : "처음 한 번만 연결해요"}</h2>
  <p class="dim">비밀번호와 비밀 키(Client secret)는 필요 없어요. 로그인 정보는 이 Mac에만 저장돼요.</p>
  <details ${S.clientId ? "" : "open"}><summary>1. 스포티파이에서 내 앱 만들기</summary><ol>
  <li><a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">스포티파이 개발자 페이지</a>에 프리미엄 계정으로 로그인하고 <b>Create app</b>을 눌러요.</li>
  <li>App name과 App description에는 <code>AutoQ</code>라고 적어요.</li>
  <li>Redirect URI에 <code>http://127.0.0.1:8791/callback</code> 을 넣고 추가해요.</li>
  <li>쓸 API를 고르라고 나오면 <b>Web API</b>를 골라요. 약관에 동의하고 저장해요.</li>
  <li>앱 화면에 보이는 <b>Client ID</b>를 복사해 아래에 붙여 넣어요.</li></ol></details>
  <label for="cid">Client ID</label><div class="row"><input id="cid" value="${esc(S.clientId)}" autocomplete="off" spellcheck="false"><button data-do="client">저장</button></div>
  <h3>2. 로그인</h3>${login}
  <h3>둘러보기와 업데이트</h3><div class="row"><button data-do="demo">가상 곡으로 보기</button><button data-do="check">새 버전 확인</button><span class="dim">지금 버전 ${esc(S.version)}</span></div></div>`;
}

function getView() {
  if (!S.loggedIn) return `<div class="narrow"><h2>스포티파이에 연결해 주세요</h2><p>연결하면 내 플레이리스트를 골라 믹스를 만들 수 있어요.</p><div class="row"><button class="go" data-do="settings">연결하러 가기</button><button data-do="demo">가상 곡으로 보기</button></div></div>`;
  const rows = playlists?.map((p) => `<li><button class="pick" data-import="${esc(p.id)}"><span>♪</span><span><b>${esc(p.name)}</b><small class="dim">${esc(p.owner)}${p.count == null ? "" : ` · ${p.count}곡`}</small></span></button></li>`).join("");
  return `<div class="narrow"><h2>어떤 플레이리스트로 믹스를 만들까요?</h2>
  <label for="link">링크로 가져오기</label><div class="row"><input id="link" placeholder="https://open.spotify.com/playlist/..."><button data-do="link">가져오기</button></div>
  <h3>내 플레이리스트</h3>${playlists ? `<ul class="list">${rows || "<li>플레이리스트가 없어요.</li>"}</ul>` : '<p class="dim">불러오는 중이에요.</p>'}</div>`;
}

function mixView() {
  return `<div class="two"><section>
  <h2>${esc(mix().name)}</h2><p id="sum" class="dim"></p>
  <div class="row"><select id="curve" aria-label="흐름"><option value="rise">점점 올리기</option><option value="arc">올렸다가 내리기</option></select>
  <button data-do="sort">순서 추천</button><button data-do="undo" id="undo">되돌리기</button></div>
  <ol class="list" id="list"></ol>
  <details><summary>BPM과 키 한꺼번에 넣기</summary><p><small class="dim">스포티파이는 BPM과 키를 알려 주지 않아요. 아래처럼 한 줄에 한 곡씩 적거나, 레코드박스에서 내보낸 재생목록 txt를 고르면 제목이 같은 곡에 BPM을 채워요. txt에 적힌 키는 틀릴 수 있어 쓰지 않아요.</small></p>
  <textarea id="paste" rows="4" aria-label="BPM과 키" placeholder="아티스트 - 제목 | 124 | 8A"></textarea>
  <div class="row"><button data-do="paste">채우기</button><input type="file" id="file" accept=".txt,text/plain" aria-label="레코드박스 재생목록 txt"></div></details>
  ${isDemo() ? "" : `<details ${found.length ? "open" : ""}><summary>비슷한 곡 찾아 넣기</summary>
  <div class="row"><select id="kind" aria-label="찾는 방법"><option value="genre">장르</option><option value="artist">아티스트</option><option value="">제목이나 단어</option></select><input id="q" aria-label="찾을 말" placeholder="house"><button data-do="search">찾기</button></div>
  <ul class="list">${found.map((t, i) => `<li><span class="grow"><b>${esc(t.title)}</b><small class="dim">${esc(t.artist)} · ${clock(t.dur).split(".")[0]} · <a href="${link(t)}" target="_blank" rel="noopener">Spotify에서 듣기</a></small></span><button data-add="${i}">추가</button></li>`).join("")}</ul></details>`}
  <h3>다 정했으면</h3><div id="publish"></div>
  <p><button data-do="copy">큐 표 전체 복사</button> <button data-do="remove">이 믹스 지우기</button></p>
  </section><section id="detail"></section></div>`;
}

const link = (t) => `https://open.spotify.com/track/${esc(t.uri.split(":")[2])}`;

function drawList() {
  const T = tracks(), ok = T.filter((t) => t.ok).length, nobpm = T.filter((t) => !t.bpm).length;
  $("#sum").textContent = `${T.length}곡 · 확인함 ${ok}곡${nobpm ? ` · BPM 없음 ${nobpm}곡` : ""}`;
  $("#undo").disabled = !past.length;
  $("#list").innerHTML = T.map((t, i) => `<li aria-current="${t.uri === sel}"><button class="pick" data-pick="${esc(t.uri)}"><span class="dim">${i + 1}</span><span><b>${esc(t.title)}</b><small class="dim">${esc(t.artist)} · ${t.bpm || "BPM 없음"} · ${esc(camelot(t.key) || "키 없음")}${t.ok ? " · 확인함" : ""}</small></span></button>
  <button data-move="${i},-1" aria-label="${esc(t.title)} 위로" ${i ? "" : "disabled"}>↑</button><button data-move="${i},1" aria-label="${esc(t.title)} 아래로" ${i < T.length - 1 ? "" : "disabled"}>↓</button></li>`).join("");
  const made = mix().made;
  $("#publish").innerHTML = isDemo()
    ? '<p class="dim">가상 곡이라 플레이리스트는 만들 수 없어요.</p>'
    : `${made?.done ? `<p>만들었어요: <a href="${esc(made.url)}" target="_blank" rel="noopener">${esc(made.name)}</a></p>` : made ? '<p class="warn">지난번에 만들다가 멈췄어요. 다시 누르면 이어서 해요.</p>' : ""}
    ${ok < T.length ? `<p class="dim">아직 확인하지 않은 곡이 ${T.length - ok}곡 있어요. 그래도 만들 수 있어요.</p>` : ""}
    <label for="pname">새 플레이리스트 이름</label><div class="row"><input id="pname" value="${esc(made && !made.done ? made.name : `${mix().name} (AutoQ)`)}" ${made && !made.done ? "disabled" : ""}><button class="go" data-do="publish">이 순서로 새로 만들기</button></div>
    <p><small class="dim">비공개로 ${T.length}곡을 담아요. 큐는 스포티파이로 옮겨지지 않으니 표를 보고 레코드박스에서 찍어요.</small></p>`;
}

function drawDetail() {
  const t = current();
  if (!t) return ($("#detail").innerHTML = '<p class="dim">왼쪽에서 곡을 골라 주세요.</p>');
  $("#detail").innerHTML = `<h2>${esc(t.title)}</h2><p class="dim">${esc(t.artist)} · ${clock(t.dur).split(".")[0]}${isDemo() ? "" : ` · <a href="${link(t)}" target="_blank" rel="noopener">Spotify에서 듣기</a>`}</p>
  <div class="fields">${FIELDS.map(([k, l]) => `<label>${l}<input data-f="${k}" value="${esc(t[k] || "")}" ${k === "key" ? 'placeholder="8A, Am"' : 'inputmode="decimal"'}></label>`).join("")}</div>
  <p><small class="dim">BPM은 레코드박스에서 곡을 덱에 올리면 보여요. 키는 확실할 때만 적고, 모르면 비워 둬요. 마디를 비워 두면 곡 길이로 어림해요.</small></p>
  <div class="row"><button class="go" data-do="ok" id="ok"></button>${isDemo() ? "" : `<button data-do="listen">▶ 이 곡 듣기</button>`}<button data-do="drop">믹스에서 빼기</button></div><div id="cues"></div>`;
  drawCues();
}

function drawCues() {
  const t = current(), T = tracks(), next = T[T.indexOf(t) + 1], c = sheet(t);
  $("#ok").textContent = t.ok ? "확인 취소" : "이대로 확인";
  if (!c) return ($("#cues").innerHTML = `<p class="warn">${t.bpm ? "40마디보다 짧은 곡은 큐 표를 만들 수 없어요." : "BPM을 적으면 큐 표가 나와요."}</p>`);
  const s = c.s, at = (b) => ((b - 1) / s.total) * 100;
  const seg = [["인트로", "g", 1, s.drop], ["드롭", "r", s.drop, s.brk], ["브레이크", "p", s.brk, s.drop2], ["드롭 2", "r", s.drop2, s.outro], ["아웃트로", "b", s.outro, s.total + 1]];
  const row = (x, head) => `<tr><td>${head}</td><td>${x.b}.1마디<br><small class="dim">${clock(s.at(x.b))}</small></td><td>${x.name}${x.est ? ' <small class="warn">어림값</small>' : ""}${x.loop ? `<br><small>${x.loop}마디 루프</small>` : ""}</td><td>${x.use}</td></tr>`;
  const table = (head, rows) => `<table><thead><tr><th>${head}</th><th>위치</th><th>이름</th><th>쓰임</th></tr></thead><tbody>${rows}</tbody></table>`;
  const pad = (x) => `<span class="pad" style="background:var(--${x.c})">${x.pad}</span>`;
  $("#cues").innerHTML = s.bad
    ? '<p class="warn">구간 순서가 맞지 않아요. 드롭, 브레이크, 두 번째 드롭, 아웃트로 순으로 마디가 커져야 해요.</p>'
    : `<div class="rule">${seg.map(([l, k, a, b]) => `<i style="background:var(--${k});width:${((b - a) / s.total) * 100}%">${l}</i>`).join("")}${c.hot.filter((x) => x.pad !== "H").map((x) => `<span style="background:var(--${x.c});left:clamp(13px,${at(x.b)}%,calc(100% - 13px))">${x.pad}</span>`).join("")}</div>
    ${s.est.length ? '<p class="warn"><small>어림값은 소리를 듣고 정한 자리가 아니에요. 레코드박스 파형을 보고 고쳐 주세요.</small></p>' : ""}
    <h3>핫 큐</h3>${table("패드", c.hot.map((x) => row(x, pad(x))).join(""))}
    <h3>메모리 큐</h3>${table("순서", c.mem.map((x, i) => row(x, i + 1)).join(""))}
    <h3>${next ? `다음 곡으로 섞기: ${esc(next.title)}` : "마지막 곡"}</h3><div class="box">${(next ? mixTips(t, next) : ["아웃트로에서 ECHO를 켜고 볼륨을 천천히 내려 마무리해요."]).map((x) => `<p>${x}</p>`).join("")}</div>
    ${next && !isDemo() && cut(t, next) ? cutBox(t, next) : ""}`;
}

const mmss = (s) => clock(Math.round(s)).split(".")[0];
function cutBox(a, b) {
  const c = cut(a, b), B = sheet(b);
  const spots = B.hot.filter((x) => x.pad !== "H").map((x) => [x.name, Math.round(B.s.at(x.b))]);
  return `<div class="box"><p><b>이어서 들어 보기</b></p>
  <div class="fields"><label>다음 곡 시작 시간 (분:초)<input id="cutin" value="${mmss(c.into)}" placeholder="${mmss(B.s.at(B.s.drop))}"></label>
  <label>큐에서 고르기<select id="cutspot"><option value="">직접 적음</option>${spots.map(([n, s]) => `<option value="${s}" ${s === Math.round(c.into) ? "selected" : ""}>${n} ${mmss(s)}</option>`).join("")}</select></label></div>
  <button data-do="cut">▶ ${mmss(c.from)}부터 듣기</button>
  <p><small class="dim">이 곡의 끝부분이 나오면 위에 생기는 버튼을 눌러요. 다음 곡이 정한 시간부터 바로 나와요.</small></p></div>`;
}

// ---------- 바꾸기 ----------
async function saveNotes(notes) {
  if (!isDemo()) await api("notes", { notes });
  for (const u in notes) Object.assign(S.tracks[u], notes[u]);
}
async function saveOrder(o, remember = true) {
  const before = mix().order;
  if (!isDemo()) await api("order", { id: mixId, order: o });
  if (remember) past.push(before);
  mix().order = o;
}
function open(id) {
  mixId = id;
  sel = mix()?.order[0] || null;
  past = [];
  found = [];
  page = "mix";
}
async function importFrom(playlist) {
  say("곡을 가져오는 중이에요.");
  const r = await api("import", { playlist });
  await refresh();
  open(r.id);
  draw();
  say(`${r.count}곡을 가져왔어요.${r.skipped ? ` 겹치거나 쓸 수 없는 ${r.skipped}개는 뺐어요.` : ""}`);
}
const same = (s) => String(s || "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
async function fill(text, withKey = true) {
  const rows = parse(text), notes = {}, missed = [];
  for (const r of rows) {
    const hits = tracks().filter((t) => same(t.title) === same(r.title));
    const exact = hits.filter((t) => { const a = same(t.artist), b = same(r.artist); return a && b && (a.includes(b) || b.includes(a)); });
    const t = exact.length === 1 ? exact[0] : !r.artist && hits.length === 1 ? hits[0] : null;
    if (!t) { missed.push(r.title); continue; }
    const n = {};
    for (const k of ["bpm", "key", "drop", "brk", "drop2", "outro", "first"]) if (r[k] && (k !== "key" || withKey)) n[k] = r[k];
    if (Object.keys(n).length) notes[t.uri] = { ...n, ok: false };
  }
  await saveNotes(notes);
  draw();
  say(rows.length ? `${Object.keys(notes).length}곡에 채웠어요.${missed.length ? ` 맞는 곡을 찾지 못한 줄: ${missed.slice(0, 5).join(", ")}${missed.length > 5 ? ` 외 ${missed.length - 5}개` : ""}` : ""}` : "읽을 수 있는 곡이 없어요. 형식을 확인해 주세요.");
}
function sheetText() {
  return tracks().map((t, i, T) => {
    const c = sheet(t), f = (y) => `${y.b}.1마디 (${clock(c.s.at(y.b))}) ${y.name}${y.loop ? ` ${y.loop}마디 루프` : ""}${y.est ? " [어림값]" : ""}`;
    return [`${i + 1}. ${t.artist} - ${t.title} (${t.bpm || "?"} BPM, ${camelot(t.key) || "?"})${t.ok ? "" : " [확인 전]"}`,
      ...(!c ? [] : c.s.bad ? ["  구간 순서를 확인해 주세요."] : ["핫 큐", ...c.hot.map((y) => `  ${y.pad} ${f(y)}`), "메모리 큐", ...c.mem.map((y) => `  ${f(y)}`)]),
      ...(T[i + 1] ? [`섞기: ${mixTips(t, T[i + 1]).join(" ")}`] : [])].join("\n");
  }).join("\n\n");
}

const actions = {
  async get() {
    page = "get";
    say();
    draw();
    if (S.loggedIn) {
      playlists = await api("playlists");
      if (page === "get") draw();
    }
  },
  settings() { page = "settings"; say(); draw(); },
  demo() {
    S.mixes.demo = { id: "demo", name: "가상 믹스", order: DEMO.map((t) => t.uri), added: 0, made: null };
    for (const t of DEMO) S.tracks[t.uri] = { ...t };
    open("demo");
    draw();
    say("가상 곡이에요. 바꿔도 저장되지 않아요.");
  },
  async client() { await api("client", { clientId: $("#cid").value }); await refresh(); draw(); say("저장했어요. 이제 로그인해 주세요."); },
  async login(_, why = "브라우저에서 로그인하고 허용을 눌러 주세요.") {
    await api("login");
    say(why);
    clearInterval(waiting);
    const until = Date.now() + 5 * 60e3;
    waiting = setInterval(async () => {
      const s = await api("state").catch(() => null);
      if (s?.loggedIn && s.user && s.canPlay) {
        clearInterval(waiting);
        await refresh();
        if (page === "mix" && mix()) draw();
        else await actions.get();
        say("스포티파이에 연결했어요.");
      }
      else if (Date.now() > until) { clearInterval(waiting); say("로그인을 기다리다 멈췄어요. 다시 눌러 주세요."); }
    }, 1500);
  },
  async logout() { await api("logout"); playlists = null; await refresh(); draw(); say("연결을 끊었어요. 만들어 둔 믹스는 남아 있어요."); },
async check() {
    say("새 버전을 확인하는 중이에요.");
    say((await showNews()) ? "" : "지금이 최신 버전이거나, 인터넷에 연결되지 않았어요.");
  },
  later() { $("#news").close(); },
  async update() {
    const buttons = $("#news").querySelectorAll("button"), tell = (m) => ($("#newsmsg").textContent = m);
    buttons.forEach((b) => (b.disabled = true));
    tell("업데이트하는 중이에요. 끝나면 앱이 저절로 다시 열려요.");
    try {
      await api("update");
      tell("다 됐어요. 앱을 다시 열게요.");
      await api("restart");
    } catch (e) {
      tell(e.message);
      buttons.forEach((b) => (b.disabled = false));
    }
  },
  async pause() { stopCut(); await api("pause"); },
  listen: () => play(current(), 0),
  async cut() {
    const T = tracks(), a = current(), b = T[T.indexOf(a) + 1], c = cut(a, b);
    if (!(await play(a, c.from, `, ${clock(c.out).split(".")[0]}쯤 넘기면 돼요`))) return;
    setCut(a, b);
    $("#cutnow").hidden = false;
  },
  cutNow: () => cutTo && play(cutTo.t, cutTo.seconds),
  link: () => importFrom($("#link").value),
  async sort() {
    if (!tracks().some((t) => t.bpm)) return say("BPM을 먼저 적어 주세요. BPM과 키를 보고 순서를 정해요.");
    const curve = $("#curve").value;
    const T = tracks(), without = T.filter((t) => !t.bpm); // BPM이 없는 곡은 맨 뒤에 모은다
    await saveOrder([...order(T.filter((t) => t.bpm), curve), ...without].map((t) => t.uri));
    drawList();
    drawDetail();
    say(`순서를 추천했어요. 화살표로 바꿀 수 있어요.${without.length ? ` BPM이 없는 ${without.length}곡은 맨 뒤에 뒀어요.` : ""}`);
  },
  async undo() { await saveOrder(past.at(-1), false); past.pop(); drawList(); drawDetail(); },
  async paste() { await fill($("#paste").value); },
  async search() {
    const kind = $("#kind").value, q = $("#q").value.trim().replaceAll('"', "");
    found = await api("search", { q: q && kind ? `${kind}:"${q}"` : q });
    draw();
    $("#kind").value = kind;
    $("#q").value = q;
    say(found.length ? "" : "찾은 곡이 없어요. 장르는 영어로 적어 보세요.");
  },
  async publish() {
    say("플레이리스트를 만드는 중이에요.");
    try {
      mix().made = await api("publish", { id: mixId, name: $("#pname").value });
      say("새 플레이리스트를 만들었어요. 레코드박스의 스포티파이 목록에서 찾아보세요.");
    } catch (e) {
      await refresh();
      throw e;
    } finally { drawList(); }
  },
  async ok() {
    const t = current(), c = sheet(t);
    if (!t.ok && (!c || c.s.bad)) return say("큐 표가 제대로 나온 뒤에 확인할 수 있어요.");
    await saveNotes({ [t.uri]: { ok: !t.ok } }); drawList(); drawCues();
  },
  async drop() {
    const i = mix().order.indexOf(sel), o = mix().order.filter((u) => u !== sel);
    await saveOrder(o, false);
    past = [];
    sel = o[i] || o[i - 1] || null;
    drawList();
    drawDetail();
  },
  async copy() {
    const box = document.createElement("textarea");
    box.value = sheetText();
    document.body.append(box);
    box.select();
    const done = document.execCommand("copy");
    box.remove();
    say(done ? "복사했어요." : "복사하지 못했어요. 다시 눌러 주세요.");
  },
  async remove(b) {
    if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "한 번 더 누르면 지워요"; return; }
    if (isDemo()) delete S.mixes.demo;
    else await api("remove", { id: mixId });
    mixId = null;
    await refresh();
    open(mixId);
    draw();
    say("믹스를 지웠어요. 스포티파이 플레이리스트는 그대로예요.");
  },
};

// 입력칸을 고치자마자 버튼을 눌러도 순서대로 처리한다.
let saving = Promise.resolve(), pressed = Promise.resolve(), release = () => {};
document.addEventListener("pointerdown", () => (pressed = new Promise((r) => (release = r))), true);
for (const n of ["pointerup", "pointercancel"]) document.addEventListener(n, () => setTimeout(release), true);

// 소리는 스포티파이 앱에서 난다. 두 곡을 겹치거나 섞지 않고, 사용자가 누를 때 끊고 다음 곡을 튼다.
let cutTo = null; // 버튼을 누르면 틀 곡: { t, seconds }
function stopCut() { cutTo = null; $("#cutnow").hidden = $("#now").hidden = true; }
function setCut(a, b) {
  cutTo = { a, t: b, seconds: cut(a, b).into };
  $("#cutnow").textContent = `다음 곡 ${mmss(cutTo.seconds)}부터 듣기`;
}
async function play(t, seconds, more = "") {
  stopCut();
  if (!S.loggedIn || !S.canPlay) {
    await actions.login(null, "듣기 권한이 새로 필요해요. 브라우저에서 한 번 더 허용한 뒤 다시 눌러 주세요.");
    return false;
  }
  say("스포티파이 앱에서 재생할게요.");
  await api("play", { uri: t.uri, seconds });
  $("#now span").textContent = `듣는 중: ${t.title} · ${clock(seconds).split(".")[0]}부터${more}`;
  $("#now").hidden = false;
  say();
  return true;
}

async function showNews() {
  const n = await api("news");
  if (!n) return false;
  $("#newstitle").textContent = `새 버전 ${n.version}이 나왔어요`;
  $("#news ul").innerHTML = n.notes.map((x) => `<li>${esc(x)}</li>`).join("");
  $("#newsmsg").textContent = "";
  if (!$("#news").open) $("#news").showModal();
  return true;
}

async function run(work) {
  if (busy) return;
  busy = true;
  try { await saving; await work(); } catch (e) { say(e.message); } finally { busy = false; }
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.do) run(() => actions[d.do](b));
  else if (d.import) run(() => importFrom(d.import));
  else if (d.pick) { sel = d.pick; drawList(); drawDetail(); if (innerWidth <= 860) $("#detail").scrollIntoView(); }
  else if (d.move) run(async () => {
    const [i, by] = d.move.split(",").map(Number), o = [...mix().order];
    [o[i], o[i + by]] = [o[i + by], o[i]];
    await saveOrder(o);
    drawList();
    drawCues();
  });
  else if (d.add) run(async () => {
    const t = found[d.add];
    await api("add", { id: mixId, track: t });
    past = [];
    await refresh();
    drawList();
    b.disabled = true;
    b.textContent = "추가함";
    say(`${t.title}을(를) 맨 뒤에 넣었어요.`);
  });
});

document.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.id === "mixes") { open(el.value); say(); return draw(); }
  if (el.id === "file" && el.files[0]) {
    const u = new Uint8Array(await el.files[0].arrayBuffer());
    const enc = u[0] === 255 && u[1] === 254 ? "utf-16le" : u[0] === 254 && u[1] === 255 ? "utf-16be" : "utf-8";
    return run(() => fill(new TextDecoder(enc).decode(u), false));
  }
  if (el.id === "cutin" || el.id === "cutspot") {
    const T = tracks(), a = current(), b = T[T.indexOf(a) + 1], raw = el.value.trim();
    if (el.id === "cutspot" && !raw) return;
    const v = !raw ? null : el.id === "cutspot" ? +raw : secs(raw); // 비우면 드롭으로 돌아간다
    if (raw && (!/^\d+(:\d{1,2})?$/.test(raw) || v >= b.dur)) say(`시간은 1:05처럼, 곡 길이 ${mmss(b.dur)}보다 짧게 적어 주세요.`);
    else {
      saving = saveNotes({ [b.uri]: { cutin: v } }).then(() => say(), (err) => say(err.message));
      await saving;
      if (cutTo?.t === b) setCut(cutTo.a, b);
    }
    await pressed;
    if (page === "mix" && current() === a) drawCues();
    return;
  }
  const k = el.dataset.f, t = current();
  if (!k || !t) return;
  const raw = el.value.trim();
  let v = k === "key" ? camelot(raw) : Math.max(0, +raw || 0);
  if (k === "key" && raw && !v) { el.value = t.key || ""; return say("키는 8A나 Am처럼 적어 주세요."); }
  if (v && LIMIT[k]) v = Math.min(LIMIT[k][1], Math.max(LIMIT[k][0], v));
  if (!["key", "bpm", "first"].includes(k)) v = Math.round(v);
  el.value = v || "";
  saving = saveNotes({ [t.uri]: { [k]: v, ok: false } }).then(() => say(), (err) => say(err.message));
  await saving;
  await pressed; // 누르는 도중에 목록을 다시 그리면 클릭이 사라진다
  if (page === "mix" && $("#list")) { drawList(); if (current() === t) drawCues(); }
});

refresh()
  .then(async () => { if (!mix() && S.loggedIn) await actions.get(); else draw(); document.body.dataset.ready = "yes"; showNews().catch(() => {}); })
  .catch((e) => say(e.message));
