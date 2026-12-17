// Checks the photo slideshow's stable seeded order (src/screensaverOrder.ts).
// No test runner in this repo, so this transpiles the one TypeScript file with the
// `typescript` package the web app already depends on and runs plain assertions.
//   npm run test:order
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const src = readFileSync(fileURLToPath(new URL('../src/screensaverOrder.ts', import.meta.url)), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { orderPhotos, nextPhoto, hashString } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const mk = (n, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: 'c' + (from + i).toString(36).padStart(8, '0'),
    takenAt: null,
    createdAt: new Date(2026, 0, 1 + ((from + i) % 300)).toISOString(),
  }));
const pool = mk(200);
let passed = 0;
const ok = (name, fn) => {
  fn();
  passed++;
  console.log('ok  ' + name);
};

ok('same seed gives the same order, whatever order the list arrives in', () => {
  const a = orderPhotos(pool, 'shuffle', 'wedding-A').map((p) => p.id);
  const b = orderPhotos([...pool].reverse(), 'shuffle', 'wedding-A').map((p) => p.id);
  assert.deepEqual(a, b);
});
ok('different seeds give different orders (two screens, one pool)', () => {
  const a = orderPhotos(pool, 'shuffle', 'screen-1').map((p) => p.id);
  const b = orderPhotos(pool, 'shuffle', 'screen-2').map((p) => p.id);
  assert.ok(a.filter((id, i) => id === b[i]).length < 10);
});
ok('adding photos never reorders the existing ones', () => {
  const before = orderPhotos(pool, 'shuffle', 's').map((p) => p.id);
  const after = orderPhotos([...pool, ...mk(50, 1000)], 'shuffle', 's').map((p) => p.id).filter((id) => before.includes(id));
  assert.deepEqual(after, before);
});
ok('removing photos never reorders the rest', () => {
  const before = orderPhotos(pool, 'shuffle', 's').map((p) => p.id);
  const gone = new Set(pool.filter((_, i) => i % 3 === 0).map((p) => p.id));
  assert.deepEqual(
    orderPhotos(pool.filter((p) => !gone.has(p.id)), 'shuffle', 's').map((p) => p.id),
    before.filter((id) => !gone.has(id)),
  );
});
ok('one pass shows every photo exactly once, then wraps to the first', () => {
  let cur = null;
  const seen = [];
  for (let i = 0; i < pool.length; i++) {
    const n = nextPhoto(pool, 'shuffle', 's', cur);
    seen.push(n.photo.id);
    cur = n.key;
  }
  assert.equal(new Set(seen).size, pool.length);
  assert.deepEqual(seen, orderPhotos(pool, 'shuffle', 's').map((p) => p.id));
  assert.equal(nextPhoto(pool, 'shuffle', 's', cur).photo.id, seen[0]);
});
ok('photos added mid-pass cause no repeat or skip of the originals', () => {
  let list = [...pool];
  let cur = null;
  const shown = [];
  const added = new Set();
  for (let i = 0; i < pool.length; i++) {
    if (i === 60) {
      const extra = mk(40, 5000);
      extra.forEach((e) => added.add(e.id));
      list = [...list, ...extra];
    }
    const n = nextPhoto(list, 'shuffle', 's', cur);
    shown.push(n.photo.id);
    cur = n.key;
  }
  assert.equal(new Set(shown).size, shown.length);
  const old = shown.filter((id) => !added.has(id));
  assert.deepEqual(old, orderPhotos(pool, 'shuffle', 's').map((p) => p.id).slice(0, old.length));
});
ok('a new photo ahead of the cursor plays this pass; one behind it waits for the next', () => {
  const order = orderPhotos(pool, 'shuffle', 's');
  const cur = nextPhoto([order[100]], 'shuffle', 's', null).key;
  let ahead = 0;
  let behind = 0;
  for (const e of mk(6000, 9000)) {
    const n = nextPhoto([...pool, e], 'shuffle', 's', cur);
    if (n.photo.id === e.id) ahead++;
    else {
      assert.equal(n.photo.id, order[101].id);
      behind++;
    }
  }
  assert.ok(ahead > 0 && behind > 0);
});
ok('a cursor on a deleted photo still advances to the right one', () => {
  const order = orderPhotos(pool, 'shuffle', 's');
  const cur = nextPhoto([order[50]], 'shuffle', 's', null).key;
  assert.equal(nextPhoto(pool.filter((p) => p.id !== order[50].id), 'shuffle', 's', cur).photo.id, order[51].id);
});
ok('empty pool gives null; a single photo repeats itself', () => {
  assert.equal(nextPhoto([], 'shuffle', 's', null), null);
  const one = mk(1);
  const a = nextPhoto(one, 'shuffle', 's', null);
  assert.equal(nextPhoto(one, 'shuffle', 's', a.key).photo.id, one[0].id);
});
ok('newest = most recently added first; chronological = oldest taken first', () => {
  const ph = [
    { id: 'a', takenAt: '2020-01-01T00:00:00Z', createdAt: '2026-03-01T00:00:00Z' },
    { id: 'b', takenAt: '2022-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'c', takenAt: null, createdAt: '2021-06-01T00:00:00Z' },
  ];
  assert.deepEqual(orderPhotos(ph, 'newest', '').map((p) => p.id), ['a', 'b', 'c']);
  assert.deepEqual(orderPhotos(ph, 'chronological', '').map((p) => p.id), ['a', 'c', 'b']);
});
ok('the shuffle is spread out, not clustered by id', () => {
  const o = orderPhotos(mk(1000), 'shuffle', 'x').slice(0, 20).map((p) => parseInt(p.id.slice(1), 36));
  assert.ok(new Set(o.map((n) => Math.floor(n / 100))).size >= 7);
});
ok('the hash is deterministic and a safe integer', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.ok(Number.isSafeInteger(hashString('abc:def')));
});
console.log(`${passed} checks passed`);
