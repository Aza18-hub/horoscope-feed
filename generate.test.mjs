import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNS, buildPrompt, dayKey, sky, validateDay, wholeWords } from './generate.mjs';

const good = () => Object.fromEntries(SIGNS.map((s) => [s, {
  headline: 'Не спорь до обеда.', text: 'Сегодня кто-то напишет первым. '.repeat(4),
  optimist: 'Ты {готов|готова} к лучшему дню. '.repeat(4), pessimist: 'Автобус уедет прямо перед носом. '.repeat(4), love: 3, money: 4, energy: 5,
}]));

test('dayKey crosses months', () => {
  assert.equal(dayKey(1, new Date('2026-12-31T23:00:00Z')), '2027-01-01');
});

test('sky uses real positions', () => {
  assert.match(sky('2026-12-08'), /Солнце: Стрелец/);
  assert.match(sky('2026-04-05'), /Солнце: Овен/);
  assert.match(buildPrompt('2026-12-08'), /2026-12-08/);
});

test('validateDay accepts a full day and strips the dot', () => {
  assert.equal(validateDay(good()).aries.headline, 'Не спорь до обеда');
});

test('wholeWords repairs endings in braces', () => {
  assert.equal(wholeWords('ты забыл{а|а} чай'), 'ты {забыл|забыла} чай');
  assert.equal(wholeWords('забыл{|а}'), '{забыл|забыла}');
  assert.equal(wholeWords('собирал{ся|ась}'), '{собирался|собиралась}');
  assert.equal(wholeWords('ты {готов|готова}, {сам|сама}'), 'ты {готов|готова}, {сам|сама}');
});

test('validateDay rejects broken answers', () => {
  const missing = good(); delete missing.leo;
  assert.throws(() => validateDay(missing), /leo/);
  const score = good(); score.virgo.love = 9;
  assert.throws(() => validateDay(score), /love/);
  const english = good(); english.libra.text = 'English text only. '.repeat(6);
  assert.throws(() => validateDay(english), /русском/);
  const mood = good(); delete mood.cancer.pessimist;
  assert.throws(() => validateDay(mood), /cancer pessimist/);
  const forms = good(); forms.pisces.optimist = 'Ты {готов/готова} к лучшему дню. '.repeat(4);
  assert.throws(() => validateDay(forms), /формы пола/);
  assert.throws(() => validateDay(null));
});
