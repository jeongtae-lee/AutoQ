// node --test tests/logic.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { cut, camelot, keyGap, order, parse, sheet, tempo } from "../autoq/web/logic.js";

test("키 표기", () => {
  assert.equal(camelot("Am"), "8A");
  assert.equal(camelot("F#m"), "11A");
  assert.equal(camelot("C"), "8B");
  assert.equal(camelot("아무거나"), "");
  assert.equal(keyGap("12A", "1A"), 1);
});
test("두 배 박자는 가까운 템포로 본다", () => assert.equal(tempo(170, 85).f, 2));
test("순서 추천은 곡을 잃거나 겹치지 않는다", () => {
  const T = Array.from({ length: 60 }, (_, i) => ({ id: i, bpm: i % 7 ? 100 + ((i * 13) % 50) : 0, key: `${(i % 12) + 1}A` }));
  assert.deepEqual(order(T, "arc").map((t) => t.id).sort((a, b) => a - b), T.map((t) => t.id));
});
test("적은 마디가 어림값보다 앞선다", () => {
  const c = sheet({ bpm: 120, dur: 240, drop: 33 });
  assert.equal(c.hot.find((x) => x.pad === "C").b, 33);
  assert.equal(c.s.at(33), 64);
  assert.ok(!c.s.est.includes("drop") && c.s.est.includes("outro"));
});
test("컷으로 들어 볼 자리", () => {
  const a = { bpm: 120, dur: 240, drop: 33, brk: 65, drop2: 81, outro: 105 };
  assert.deepEqual(cut(a, { ...a, bpm: 122 }), { from: 196, out: 208, into: 0 });
  assert.equal(cut(a, { ...a, bpm: 150 }).into, (32 * 240) / 150); // 템포 차이가 크면 드롭부터
  assert.equal(cut(a, { bpm: 0, dur: 200 }), null);
});
test("듣기 도구의 한 줄을 읽는다", () => {
  assert.deepEqual(parse("가수 - 제목 | 124 | 8A | 3:20 | 17,,65,97,0.35")[0],
    { artist: "가수", title: "제목", bpm: 124, key: "8A", dur: 200, drop: 17, drop2: 65, outro: 97, first: 0.35 });
});
