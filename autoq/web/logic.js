// 순서 추천과 큐 계산. 화면과 상관없는 순수 함수만 둔다.
// 구간 값(drop, brk, drop2, outro)은 1부터 세는 마디 번호이고, 비어 있으면 곡 길이로 어림한다.
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 },
  MAJ = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
function camelot(k) {
  k = String(k || "").trim();
  let m = k.match(/^(1[0-2]|[1-9])\s*([ABab])$/);
  if (m) return m[1] + m[2].toUpperCase();
  m = k.match(/^([A-Ga-g])\s*([#♯b♭]?)\s*(m|min|minor|maj|major)?$/);
  if (!m) return "";
  let n = NOTE[m[1].toUpperCase()] + (/[#♯]/.test(m[2]) ? 1 : m[2] ? -1 : 0);
  const minor = /^m(in|inor)?$/.test(m[3] || "");
  if (minor) n += 3;
  return MAJ[(n + 12) % 12] + (minor ? "A" : "B");
}
function secs(s) {
  const p = String(s || "")
    .trim()
    .split(":")
    .map(Number);
  return p.some(isNaN) ? 0 : p.reduce((a, x) => a * 60 + x, 0);
}
function clock(s) {
  s = Math.max(0, Math.round(s * 10) / 10);
  const m = Math.floor(s / 60),
    r = (s - m * 60).toFixed(1);
  return m + ":" + r.padStart(4, "0");
}
function keyGap(a, b) {
  a = camelot(a);
  b = camelot(b);
  if (!a || !b) return null;
  const d = Math.abs(parseInt(a) - parseInt(b)),
    c = Math.min(d, 12 - d);
  return a.slice(-1) === b.slice(-1) ? c : c + 1;
}
function tempo(a, b) {
  if (!a || !b) return null;
  let best = null;
  for (const f of [1, 2, 0.5]) {
    const p = (a / (b * f) - 1) * 100;
    if (!best || Math.abs(p) < Math.abs(best.p)) best = { p, f };
  }
  return best;
}
function cost(a, b) {
  const t = tempo(a.bpm, b.bpm),
    k = keyGap(a.key, b.key);
  return (
    (t ? Math.min(Math.abs(t.p), 20) * 1.2 + (t.f !== 1 ? 4 : 0) : 8) +
    (k === null ? 3 : k <= 1 ? k : Math.min(k, 5) * 1.5)
  );
}
function order(T, curve) {
  const n = T.length;
  if (n < 3) return [...T].sort((a, b) => a.bpm - b.bpm);
  const byE = [...T].sort((a, b) => (a.energy || 3) - (b.energy || 3) || a.bpm - b.bpm),
    rank = new Map(byE.map((t, i) => [t, i / (n - 1)]));
  const goal = (i) => {
    const x = i / (n - 1);
    return curve === "arc" ? (x < 0.7 ? x / 0.7 : 1 - ((x - 0.7) / 0.3) * 0.6) : x;
  };
  const C = byE.map((a) => byE.map((b) => cost(a, b))),
    R = byE.map((t) => rank.get(t)),
    at = (o, i) => Math.abs(R[o[i]] - goal(i)) * 10,
    total = (o) => {
      let s = 0;
      for (let i = 0; i < n; i++) s += at(o, i) + (i ? C[o[i - 1]][o[i]] : 0);
      return s;
    };
  let o = byE.map((_, i) => i),
    best = total(o);
  const end = Date.now() + 1500;
  for (let hit = true; hit && Date.now() < end;) {
    hit = false;
    for (let i = 0; i < n && Date.now() < end; i++)
      for (let j = i + 1; j < n; j++) {
        const sw = o.slice();
        sw[i] = o[j];
        sw[j] = o[i];
        const rev = o.slice();
        for (let x = i; x <= j; x++) rev[x] = o[i + j - x];
        for (const c of [rev, sw]) {
          const s = total(c);
          if (s < best - 1e-9) {
            best = s;
            o = c;
            hit = true;
          }
        }
      }
  }
  return o.map((i) => byE[i]);
}
function shape(t) {
  if (!t.bpm || !t.dur) return null;
  const bar = 240 / t.bpm,
    total = Math.floor((t.dur - (t.first || 0)) / bar);
  if (total < 40) return null;
  const s = (x) => Math.max(8, Math.round((total * x) / 8) * 8) + 1,
    e = { drop: s(0.25), brk: s(0.5), drop2: s(0.62), outro: s(0.85) };
  if (e.drop2 <= e.brk) e.drop2 = e.brk + 8;
  if (e.outro <= e.drop2) e.outro = e.drop2 + 8;
  if (e.outro > total - 4) e.outro = Math.max(e.drop2 + 1, total - 7);
  const v = {},
    est = [];
  for (const k in e) {
    if (t[k]) v[k] = t[k];
    else {
      v[k] = e[k];
      est.push(k);
    }
  }
  const seq = [1, v.drop, v.brk, v.drop2, v.outro, total + 1],
    bad = seq.some((x, i) => i && x <= seq[i - 1]);
  return { ...v, total, bar, est, bad, at: (b) => (t.first || 0) + (b - 1) * bar };
}
function sheet(t) {
  const s = shape(t);
  if (!s) return null;
  const L = Math.min(4, s.total + 1 - s.outro),
    E = (k) => s.est.includes(k),
    hot = [],
    mem = [];
  const h = (pad, c, name, b, use, est) => hot.push({ pad, c, name, b, use, est }),
    m = (name, b, use, est, loop) => mem.push({ name, b, use, est, loop });
  h("A", "g", "첫 박", 1, "다음 곡으로 섞기 시작하는 자리");
  const bu = s.drop > 16 ? s.drop - 16 : s.drop > 8 ? s.drop - 8 : 0;
  if (bu > 1) h("B", "b", "빌드업", bu, "드롭 앞부터 짧게 들어갈 때", E("drop"));
  h("C", "r", "드롭 / 후렴", s.drop, "에너지를 바로 올릴 때", E("drop"));
  if (t.vocal) h("D", "y", "보컬 시작", t.vocal, "앞 곡 보컬과 겹치지 않는지 확인");
  h("E", "p", "브레이크", s.brk, "분위기를 낮추거나 빠져나갈 때", E("brk"));
  h("F", "r", "두 번째 드롭", s.drop2, "짧게 틀 때 C에서 건너뛰는 자리", E("drop2"));
  h("G", "b", "아웃트로", s.outro, "다음 곡 A를 누르는 자리", E("outro"));
  h("H", "o", "아웃트로 루프", s.outro, `${L}마디 루프로 저장. 섞을 시간이 모자랄 때`, E("outro"));
  const il = s.drop - 1 >= 8 ? 4 : Math.min(4, s.drop - 1),
    rep = Math.ceil((16 - (s.drop - 1)) / il);
  m(
    "시작 + 루프",
    1,
    s.drop - 1 < 16
      ? `인트로가 ${s.drop - 1}마디로 짧아요. ${il}마디 루프를 ${rep}번 더 돌리면 ${s.drop - 1 + rep * il}마디로 늘어나요`
      : "첫 4마디 루프. 다음 곡 준비가 늦을 때",
    s.drop - 1 < 16 && E("drop"),
    il,
  );
  m("드롭 8마디 전", Math.max(1, s.drop - 8), "필터를 걸기 시작", E("drop"));
  m("브레이크", s.brk, "에너지가 내려가는 지점", E("brk"));
  const pre = s.outro - 32 > s.drop ? 32 : 16;
  m(`나갈 준비 (${pre}마디 전)`, Math.max(1, s.outro - pre), "다음 곡을 덱에 올리고 템포 맞추기", E("outro"));
  m("아웃트로", s.outro, "섞기 시작", E("outro"));
  mem.sort((a, b) => a.b - b.b);
  return { s, hot, mem };
}
function mix(a, b) {
  const t = tempo(a.bpm, b.bpm),
    k = keyGap(a.key, b.key),
    A = shape(a),
    B = shape(b);
  if (!t || !A || !B) return ["두 곡의 BPM과 길이가 있으면 섞는 방법이 나와요."];
  const p = Math.abs(t.p),
    room = Math.min(A.total + 1 - A.outro, B.drop - 1),
    fit = (x) => [32, 16, 8, 4].find((n) => n <= x && n <= room) || 4,
    out = [];
  const info = `템포 차이 ${p.toFixed(1)}%${t.f !== 1 ? " (반박 또는 두 배 박자로 맞춤)" : ""}, 키 ${k === null ? "정보 없음" : k <= 1 ? "잘 맞음" : "충돌할 수 있음"}`;
  out.push(info);
  if (p > 6) {
    out.push(
      `길게 겹치지 말고 끊어 가요. 이 곡 G(${A.outro}마디)에서 BEAT FX의 ECHO를 1박으로 켜고 볼륨을 내린 뒤, 다음 곡 C(드롭)를 눌러요.`,
    );
  } else if (k !== null && k > 1) {
    const n = fit(8);
    out.push(
      `이 곡 G에서 다음 곡 A를 시작해 ${n}마디만 겹쳐요. 이 곡에 필터(CFX)를 천천히 걸어 음을 줄이며 빼면 키 충돌이 덜 들려요.`,
    );
  } else {
    const n = fit(p <= 3 ? 32 : 16);
    out.push(
      `이 곡 G에서 다음 곡 A를 시작해 ${n}마디 겹쳐요. 다음 곡은 LOW를 내려 두고, ${n / 2}마디째에 두 곡의 LOW를 맞바꾼 뒤 이 곡을 빼요.`,
    );
  }
  if (room < 8) out.push("겹칠 자리가 8마디보다 짧아요. 이 곡의 H 루프로 시간을 벌어요.");
  return out;
}
function parse(text) {
  const L = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((x) => x.trim());
  if (!L.length) return [];
  if (L[0].includes("\t")) {
    const H = L[0].split("\t").map((x) => x.trim().toLowerCase()),
      f = (...r) => H.findIndex((h) => r.some((x) => x.test(h)));
    const c = {
      title: f(/^track title$/, /^title$/, /제목/, /곡명/),
      artist: f(/^artist$/, /아티스트/),
      bpm: f(/^bpm$/),
      key: f(/^key$/, /^키$/, /^조성$/),
      dur: f(/^time$/, /^시간$/, /길이/),
    };
    if (c.title < 0) return [];
    return L.slice(1)
      .map((l) => {
        const v = l.split("\t"),
          g = (k) => (c[k] < 0 ? "" : (v[c[k]] || "").trim());
        return {
          title: g("title"),
          artist: g("artist"),
          bpm: +g("bpm") || 0,
          key: g("key"),
          dur: secs(g("dur")),
        };
      })
      .filter((t) => t.title);
  }
  return L.map((l) => {
    const [n, b, k, d, m] = l.split("|").map((x) => x.trim()),
      i = n.indexOf(" - "),
      e = {};
    if (m)
      m.split(",").forEach((v, j) => {
        const q = ["drop", "brk", "drop2", "outro", "first"][j];
        if (q && +v > 0) e[q] = +v;
      });
    return {
      ...e,
      artist: i < 0 ? "" : n.slice(0, i).trim(),
      title: i < 0 ? n : n.slice(i + 3).trim(),
      bpm: +b || 0,
      key: k || "",
      dur: secs(d),
    };
  }).filter((t) => t.title);
}

// 컷으로 들어 볼 자리(초). 앞 곡은 아웃트로 바로 앞까지, 다음 곡은 섞는 법에서 권하는 첫 박이나 드롭부터.
function cut(a, b) {
  const A = shape(a), B = shape(b), t = tempo(a.bpm, b.bpm);
  if (!A || !B || !t || A.bad || B.bad) return null;
  const out = A.at(A.outro);
  return { from: Math.max(0, out - 12), out, into: B.at(Math.abs(t.p) > 6 ? B.drop : 1) };
}

export { cut, camelot, secs, clock, keyGap, tempo, order, shape, sheet, mix, parse };
