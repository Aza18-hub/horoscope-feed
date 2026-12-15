import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNS, applyFixes, buildPrompt, buildProofPrompt, buildWordsPrompt, dayKey, influences, sky, unknownWords, validateDay, wholeWords } from './generate.mjs';

const good = () => Object.fromEntries(SIGNS.map((s) => [s, {
  headline: 'Не спорь до обеда.', text: 'Сегодня состоится важный разговор. '.repeat(12),
  optimist: 'Ты {готов|готова} к лучшему дню. '.repeat(6), pessimist: 'Чужие обещания растают к вечеру. '.repeat(6), love: 3, money: 4, energy: 5,
}]));

test('dayKey crosses months', () => {
  assert.equal(dayKey(1, new Date('2026-12-31T23:00:00Z')), '2027-01-01');
});

test('sky uses real positions', () => {
  assert.match(sky('2026-12-08'), /Солнце: Стрелец/);
  assert.match(sky('2026-04-05'), /Солнце: Овен/);
  assert.match(buildPrompt('2026-12-08'), /2026-12-08/);
});

test('influences count spheres from the reader\'s own sign', () => {
  // Venus is in Scorpio on this day: the reader's own sign for Scorpio, the seventh from Taurus.
  const lines = influences('2026-12-08').split('\n');
  assert.equal(lines.length, 12);
  assert.match(lines[7], /^Скорпион: .*Венера — личность/);
  assert.match(lines[1], /^Телец: .*Венера — партнёрство/);
  const events = lines.map((l) => l.match(/событие дня: ([^;]+)/)[1]);
  assert.equal(new Set(events).size, 12);
});

test('buildPrompt lists the headlines of neighbouring days', () => {
  assert.doesNotMatch(buildPrompt('2026-12-08'), /соседних дней/);
  assert.match(buildPrompt('2026-12-08', [good()]), /соседних дней.*Не спорь до обеда/);
});

test('validateDay separates paragraphs with one empty line', () => {
  const day = good(); day.aries.text = `${'Первый абзац. '.repeat(20)}\n${'Второй абзац. '.repeat(20)}`;
  assert.match(validateDay(day).aries.text, /абзац\.\n\nВторой/);
});

test('validateDay accepts a full day and strips the dot', () => {
  assert.equal(validateDay(good()).aries.headline, 'Не спорь до обеда');
});

test('wholeWords repairs endings in braces', () => {
  assert.equal(wholeWords('ты забыл{а|а} чай'), 'ты {забыл|забыла} чай');
  assert.equal(wholeWords('ты {чувствуешь|чувствуешь} силу'), 'ты чувствуешь силу');
  assert.equal(wholeWords('забыл{|а}'), '{забыл|забыла}');
  assert.equal(wholeWords('собирал{ся|ась}'), '{собирался|собиралась}');
  assert.equal(wholeWords('ты {готов|готова}, {сам|сама}'), 'ты {готов|готова}, {сам|сама}');
});

test('unknownWords finds typos and leaves real words alone', () => {
  assert.deepEqual(unknownWords('Ты {готов|годова} навесть порядок в своём inner мире'), ['годова', 'навесть', 'inner']);
  assert.deepEqual(unknownWords('Все вокруг अचानक вспомнят').length > 0, true);
  assert.deepEqual(unknownWords('Кто-то из-за Луны в Овне расставит точки над i'), []);
});

test('buildProofPrompt points at words missing from the dictionary', () => {
  const day = good(); day.leo.text += 'Будь подозетрительно добр.';
  assert.match(buildProofPrompt(day), /leo\.text: подозетрительно/);
  assert.doesNotMatch(buildProofPrompt(good()), /нет в словаре/);
});

test('buildWordsPrompt shows only the texts with unknown words', () => {
  const day = good(); day.leo.text += 'Помогай, не ждя награды.'; day.virgo.headline = 'Тихий вечер';
  const prompt = buildWordsPrompt(day);
  assert.match(prompt, /leo\.text: ждя/);
  assert.doesNotMatch(prompt, /Тихий вечер/);
});

test('applyFixes makes small corrections and skips the doubtful ones', () => {
  const day = good();
  day.leo.headline = 'Ты {готов|годова} к спору';
  day.virgo.headline = 'Друзья в твого доме';
  day.pisces.headline = 'Ты забыл о главном';
  const fix = (sign, wrong, right, field = 'headline') => ({ sign, field, wrong, right });
  const { day: next, applied } = applyFixes(day, [
    fix('leo', '{готов|годова}', '{готов|готова}'),
    fix('virgo', 'твого', 'твоём'),
    fix('pisces', 'забыл', '{забыл|забыла}'),
    fix('aries', 'обеда', 'абеда'), // brings in a typo
    fix('aries', 'обеда', 'обеда, а лучше вообще никогда в жизни'), // rewrites
    fix('aries', 'обед', 'ужин'), // part of a word
    fix('aries', 'разговор', 'спор', 'text'), // occurs many times
    fix('aries', 'обеда', 'обеда}'), // breaks the braces
    fix('nobody', 'a', 'b'), fix('aries', 'a', 'b', 'love'), {},
  ]);
  assert.equal(applied, 3);
  assert.equal(next.leo.headline, 'Ты {готов|готова} к спору');
  assert.equal(next.virgo.headline, 'Друзья в твоём доме');
  assert.equal(next.pisces.headline, 'Ты {забыл|забыла} о главном');
  assert.equal(next.aries.headline, 'Не спорь до обеда');
  assert.equal(day.virgo.headline, 'Друзья в твого доме');
  assert.equal(applyFixes(good(), undefined).applied, 0);
});

test('validateDay rejects broken answers', () => {
  const missing = good(); delete missing.leo;
  assert.throws(() => validateDay(missing), /leo/);
  const score = good(); score.virgo.love = 9;
  assert.throws(() => validateDay(score), /love/);
  const english = good(); english.libra.text = 'English text only. '.repeat(20);
  assert.throws(() => validateDay(english), /русском/);
  const mood = good(); delete mood.cancer.pessimist;
  assert.throws(() => validateDay(mood), /cancer pessimist/);
  const forms = good(); forms.pisces.optimist = 'Ты {готов/готова} к лучшему дню. '.repeat(6);
  assert.throws(() => validateDay(forms), /формы пола/);
  assert.throws(() => validateDay(null));
});
