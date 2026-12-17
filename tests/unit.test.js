const { test } = require('node:test');
const assert = require('node:assert/strict');
const clinical = require('../server/lib/clinical');
const auth = require('../server/lib/auth');
const { money } = require('../server/lib/http');

const P = (o) => ({ result_type: 'numeric', name: 'X', options: [], abnormal_options: [], critical_low: null, critical_high: null, ...o });

test('age calculation from DOB and from recorded age', () => {
  const at = new Date('2026-01-01T00:00:00Z');
  assert.equal(clinical.ageDays({ dob: '2025-12-25' }, at), 7);
  assert.equal(Math.floor(clinical.ageDays({ dob: '1990-01-01' }, at) / 365.25), 36);
  assert.equal(clinical.ageDays({ dob: null, age_years: 30, age_recorded_on: '2026-01-01' }, at), 10958);
  assert.ok(clinical.ageDays({ dob: null, age_years: 30, age_recorded_on: '2025-01-01' }, at) > 10958, 'recorded age advances over time');
  assert.match(clinical.ageText({ dob: new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10) }), /days?$/);
});

test('reference range selection prefers sex-specific and narrowest band', () => {
  const ranges = [{ sex: 'A', age_min_days: 0, age_max_days: 365000, low: 1, high: 2 }, { sex: 'F', age_min_days: 0, age_max_days: 365000, low: 3, high: 4 },
    { sex: 'F', age_min_days: 0, age_max_days: 30, low: 5, high: 6 }];
  assert.equal(clinical.pickRange(ranges, 'M', 100).low, 1);
  assert.equal(clinical.pickRange(ranges, 'F', 100).low, 3);
  assert.equal(clinical.pickRange(ranges, 'F', 10).low, 5);
  assert.equal(clinical.pickRange([ranges[2]], 'M', 10), null);
});

test('flagging: normal, low, high, critical, boundaries, text and qualitative', () => {
  const rg = { low: 10, high: 20, text_range: '' };
  const p = P({ critical_low: 5, critical_high: 30 });
  const f = (v) => clinical.evaluate(p, v, rg).flag;
  assert.deepEqual([f('10'), f('20'), f('15'), f('9.99'), f('20.01'), f('5'), f('4'), f('30'), f('31')], ['', '', '', 'L', 'H', 'LL', 'LL', 'HH', 'HH']);
  assert.equal(clinical.evaluate(p, '', rg), null, 'blank = not recorded');
  assert.throws(() => clinical.evaluate(p, 'twelve', rg), /not a number/);
  assert.equal(clinical.evaluate(P({}), '999', null).flag, '', 'no range -> no flag');
  const q = P({ result_type: 'qualitative', options: ['Negative', 'Positive'], abnormal_options: ['Positive'] });
  assert.equal(clinical.evaluate(q, 'Positive', null).flag, 'A');
  assert.equal(clinical.evaluate(q, 'Negative', null).flag, '');
  assert.throws(() => clinical.evaluate(q, 'Maybe', null), /not one of/);
  assert.equal(clinical.evaluate(P({ result_type: 'text' }), 'Free text finding', null).flag, '');
  assert.equal(clinical.refText({ low: 1, high: 2, text_range: '' }, {}), '1 - 2');
  assert.equal(clinical.refText({ low: null, high: 5, text_range: '' }, {}), '< 5');
});

test('passwords are salted scrypt hashes and policy is enforced', async () => {
  const h1 = await auth.hashPassword('Correct-Horse-9'), h2 = await auth.hashPassword('Correct-Horse-9');
  assert.notEqual(h1, h2, 'unique salts');
  assert.ok(h1.startsWith('scrypt$') && !h1.includes('Correct'));
  assert.ok(await auth.verifyPassword('Correct-Horse-9', h1));
  assert.ok(!(await auth.verifyPassword('correct-horse-9', h1)));
  assert.ok(!(await auth.verifyPassword('x', 'garbage')));
  assert.throws(() => auth.checkPasswordPolicy('short1'), /10 characters/);
  assert.throws(() => auth.checkPasswordPolicy('alllettersnodigits'), /digits/);
  assert.throws(() => auth.checkPasswordPolicy('jsmith-2026-xyz', 'jsmith'), /username/);
  assert.doesNotThrow(() => auth.checkPasswordPolicy('Good-Enough-2026', 'jsmith'));
});

test('money rounding', () => { assert.equal(money(0.1 + 0.2), 0.3); assert.equal(money(99.999), 100); });
