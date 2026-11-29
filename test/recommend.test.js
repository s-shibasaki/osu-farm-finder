import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, speedOf, weightedPp, totalPpGain, gradeOf } from '../src/recommend.js';

const sc = (beatmapId, pp, mods = [], extra = {}) => ({
  beatmapId, beatmapsetId: extra.set ?? beatmapId * 10, artist: 'A', title: 'T' + beatmapId,
  version: 'v', stars: extra.stars ?? 5, length: extra.length ?? 90, bpm: 180, mods, pp,
  ...(extra.acc != null ? { accuracy: extra.acc, rank: extra.rank, misses: extra.misses } : {}),
});

// Me: maps 1..10. Similar players (s1..s5) share maps 1..5 and all have map 100 (NM) and 200 (DT).
// Dissimilar players (d1..d5) share nothing and all have map 300.
function data() {
  const myBest = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((b, i) => sc(b, 150 - i * 5));
  myBest.push(sc(400, 90)); // I have map 400 but weakly
  myBest.push(sc(500, 128)); // I have map 500 almost as well as others
  const similar = Array.from({ length: 5 }, (_, i) => ({
    id: 10 + i, username: 's' + i, pp: 3200,
    best: [1, 2, 3, 4, 5].map((b) => sc(b, 140)).concat([
      sc(100, 130 + i), sc(200, 120, ['DT', 'HD']), sc(200, 110), sc(400, 140), sc(500, 130),
      sc(600, 125, [], { set: 10 }), // another difficulty of my map 1's song
      sc(700, 150, [], { stars: 6.5, length: 300 }),
    ]),
  }));
  const dissimilar = Array.from({ length: 5 }, (_, i) => ({
    id: 20 + i, username: 'd' + i, pp: 3200, best: [sc(300, 160), sc(301, 100)],
  }));
  return { me: { id: 1, username: 'me' }, scope: 'country', myBest, neighbors: [...similar, ...dissimilar] };
}

test('speedOf groups speed mods', () => {
  assert.equal(speedOf(['DT', 'HD']), 'DT');
  assert.equal(speedOf(['NC']), 'DT');
  assert.equal(speedOf(['HT']), 'HT');
  assert.equal(speedOf(['HD', 'HR']), 'NM');
});

test('recommends maps popular among similar players only', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const keys = r.rows.map((x) => `${x.beatmapId}:${x.speed}`);
  assert.ok(keys.includes('100:NM'));
  assert.ok(!keys.some((k) => k.startsWith('300:')), 'dissimilar players are not used');
  assert.equal(r.usedPlayers, 5, 'players with zero similarity are dropped');
  assert.equal(r.similarPlayers[0].similarity, 7.3); // maps 1-5, 400, 500 = 7; map 600 (same song as 1) = 0.3
});

test('NM and DT are counted separately', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const dt = r.rows.find((x) => x.beatmapId === 200 && x.speed === 'DT');
  const nm = r.rows.find((x) => x.beatmapId === 200 && x.speed === 'NM');
  assert.equal(dt.medianPp, 120);
  assert.equal(nm.medianPp, 110);
  assert.deepEqual(dt.mods, [{ mods: 'DTHD', count: 5 }]);
});

test('keeps maps I have only if I am clearly behind', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const m400 = r.rows.find((x) => x.beatmapId === 400);
  assert.equal(m400.myPp, 90);
  assert.ok(!r.rows.some((x) => x.beatmapId === 500), '128 vs 130 is already farmed');
  assert.ok(!r.rows.some((x) => x.beatmapId <= 10));
});

test('flags another difficulty of a song I already have', () => {
  const r = recommend(data(), { minPlayers: 3 });
  assert.equal(r.rows.find((x) => x.beatmapId === 600).sameSongInMyBest, true);
  assert.equal(r.rows.find((x) => x.beatmapId === 100).sameSongInMyBest, false);
});

test('filters by stars, length and speed', () => {
  const d = data();
  assert.ok(!recommend(d, { minPlayers: 3, maxStars: 6 }).rows.some((x) => x.beatmapId === 700));
  assert.ok(!recommend(d, { minPlayers: 3, maxLength: 120 }).rows.some((x) => x.beatmapId === 700));
  assert.ok(recommend(d, { minPlayers: 3, speed: 'DT' }).rows.every((x) => x.speed === 'DT'));
  assert.equal(recommend(d, { minPlayers: 6 }).rows.length, 0);
});

test('rankIfAdded places the median pp in my top scores', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const m700 = r.rows.find((x) => x.beatmapId === 700); // 150pp; my #1 is 150 -> lands at #2
  assert.equal(m700.rankIfAdded, 2);
  assert.equal(r.myTop1Pp, 150);
});

test('weightedPp follows the osu! 0.95 weighting', () => {
  assert.equal(weightedPp([100, 200]), 200 + 100 * 0.95);
  assert.equal(weightedPp([]), 0);
});

test('totalPpGain inserts new maps and replaces better scores on the same map', () => {
  const gain = totalPpGain([sc(1, 200), sc(2, 100), sc(2, 80, ['DT'])]);
  const base = 200 + 100 * 0.95;
  // New map at 150pp: 200, 150, 100
  assert.ok(Math.abs(gain(3, 150) - (200 + 150 * 0.95 + 100 * 0.95 ** 2 - base)) < 1e-9);
  // Map 2 improved from 100 to 150: 200, 150 (the old 100 is replaced; the 80 DT score never counted)
  assert.ok(Math.abs(gain(2, 150) - (200 + 150 * 0.95 - base)) < 1e-9);
  // A worse score on a map I have changes nothing
  assert.equal(gain(2, 90), 0);
});

test('rows carry ppGain, and new maps gain more than retakes of the same pp', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const m100 = r.rows.find((x) => x.beatmapId === 100);
  const m400 = r.rows.find((x) => x.beatmapId === 400); // I already have 90pp there
  assert.ok(m100.ppGain > 0);
  assert.ok(m400.ppGain > 0);
  const fresh = totalPpGain(data().myBest)(999, m400.medianPp);
  assert.ok(m400.ppGain < fresh, 'replacing my 90pp score gains less than a brand-new map');
});

test('expectedGain = ppGain × share of similar players, and rows are ordered by it', () => {
  const r = recommend(data(), { minPlayers: 3 });
  for (const x of r.rows) {
    // ppGain is shown rounded to 0.1 while expectedGain uses the unrounded value, so allow that much.
    assert.ok(Math.abs(x.expectedGain - (x.ppGain * x.players) / r.usedPlayers) <= (0.05 * x.players) / r.usedPlayers + 0.01, `${x.beatmapId}: ${x.expectedGain} vs ${x.ppGain}×${x.players}/${r.usedPlayers}`);
  }
  for (let i = 1; i < r.rows.length; i++) assert.ok(r.rows[i - 1].expectedGain >= r.rows[i].expectedGain);
});

test('a rewarding map taken by few players ranks below a decent map taken by many', () => {
  // me: a few top scores; 10 similar players all share map 1 with me.
  const myBest = [sc(1, 100), sc(2, 90), sc(3, 80)];
  const neighbors = Array.from({ length: 10 }, (_, i) => ({
    id: 100 + i, username: 'n' + i, pp: 1000,
    best: [sc(1, 100), sc(50, 95)] // everyone has map 50 at 95pp
      .concat(i < 3 ? [sc(60, 150)] : []), // only 3 players have map 60 at 150pp
  }));
  const r = recommend({ me: { id: 1 }, scope: 'country', myBest, neighbors }, { minPlayers: 3 });
  const m50 = r.rows.find((x) => x.beatmapId === 50);
  const m60 = r.rows.find((x) => x.beatmapId === 60);
  assert.ok(m60.ppGain > m50.ppGain, 'map 60 would add more pp if you got it');
  assert.ok(m50.expectedGain > m60.expectedGain, 'but map 50 is more likely');
  assert.equal(r.rows[0].beatmapId, 50);
});

test('gradeOf merges silver grades', () => {
  assert.equal(gradeOf('XH'), 'SS');
  assert.equal(gradeOf('X'), 'SS');
  assert.equal(gradeOf('SH'), 'S');
  assert.equal(gradeOf('A'), 'A');
});

test('rows show the accuracy, misses and grade similar players got', () => {
  const d = data();
  const plays = [
    { acc: 0.99, rank: 'SH', misses: 0 },
    { acc: 0.97, rank: 'A', misses: 2 },
    { acc: 0.98, rank: 'S', misses: 0 },
    { acc: 0.95, rank: 'A', misses: 3 },
    { acc: 0.96, rank: 'B', misses: 5 },
  ];
  d.neighbors.slice(0, 5).forEach((n, i) => {
    n.best = n.best.map((s) => (s.beatmapId === 100 ? sc(100, s.pp, [], plays[i]) : s));
  });
  const r = recommend(d, { minPlayers: 3 });
  const m100 = r.rows.find((x) => x.beatmapId === 100);
  assert.equal(m100.medianAcc, 97);
  assert.equal(m100.medianMisses, 2);
  assert.equal(m100.medianRank, 'A'); // S, S, A, A, B -> the middle one is A
  assert.deepEqual(m100.ranks, [{ rank: 'S', count: 2 }, { rank: 'A', count: 2 }, { rank: 'B', count: 1 }]);
});

test('scores cached without accuracy data give nulls instead of errors', () => {
  const r = recommend(data(), { minPlayers: 3 });
  const m100 = r.rows.find((x) => x.beatmapId === 100);
  assert.equal(m100.medianAcc, null);
  assert.equal(m100.medianMisses, null);
  assert.equal(m100.medianRank, null);
  assert.deepEqual(m100.ranks, []);
});
