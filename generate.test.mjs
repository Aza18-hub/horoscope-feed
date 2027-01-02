import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNS, applyFixes, buildPrompt, buildProofPrompt, buildWordsPrompt, dayKey, emptyDays, generateDay, influences, modelsFor, pause, sky, unknownWords, validateDay, wholeWords } from './generate.mjs';

const good = () => Object.fromEntries(SIGNS.map((s) => [s, {
  headline: 'Не спорь до обеда.', text: 'Сегодня состоится важный разговор. '.repeat(12),
  optimist: 'Ты {готов|готова} к лучшему дню. '.repeat(16), pessimist: 'Чужие обещания растают к вечеру. '.repeat(12), love: 3, money: 4, energy: 5,
}]));

test('dayKey crosses months', () => {
  assert.equal(dayKey(1, new Date('2026-12-31T23:00:00Z')), '2027-01-01');
});

test('the spare model writes only the days that readers would see empty', () => {
  const now = new Date('2026-12-30T03:17:00Z');
  assert.equal(modelsFor('2026-12-30', false, now).length, 2);
  assert.equal(modelsFor('2027-01-07', false, now).length, 2);
  assert.equal(modelsFor('2027-01-08', false, now).length, 1);
  assert.equal(modelsFor('2026-12-31', true, now).length, 1);
});

test('emptyDays covers yesterday and the week, but not the reserve', () => {
  const now = new Date('2026-12-30T03:17:00Z');
  const days = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [dayKey(i - 1, now), {}]));
  assert.deepEqual(emptyDays(days, now), []);
  delete days['2026-12-29']; delete days['2027-01-07'];
  assert.deepEqual(emptyDays(days, now), ['2026-12-29', '2027-01-07']);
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
  assert.match(lines[7], /^Скорпион: .*Венера — настроение/);
  assert.match(lines[1], /^Телец: .*Венера — брак/);
  const events = lines.map((l) => l.match(/предскажи: ([^;]+)/)[1]);
  assert.equal(new Set(events).size, 12);
});

test('buildPrompt lists the headlines of neighbouring days', () => {
  assert.doesNotMatch(buildPrompt('2026-12-08'), /соседних дней/);
  assert.match(buildPrompt('2026-12-08', [good()]), /соседних дней.*Не спорь до обеда/);
});

test('buildPrompt can ask for some of the signs', () => {
  const prompt = buildPrompt('2026-12-08', [], ['leo', 'pisces']);
  assert.match(prompt, /для знаков: Лев, Рыбы\./);
  assert.match(prompt, /с ключами leo, pisces\./);
  assert.match(prompt, /^Рыбы: начни/m);
  assert.doesNotMatch(prompt, /^Овен: начни/m);
});

test('the examples in the prompt are as long as the texts must be', () => {
  const examples = [...buildPrompt('2026-12-08').matchAll(/^Пример \w+:\n"(.+)"$/gm)].map((m) => m[1].replaceAll('\\n\\n', '\n\n'));
  assert.equal(examples.length, 3);
  for (const e of examples) assert.ok(e.length >= 420 && e.length <= 800, `${e.length}: ${e.slice(0, 40)}`);
});

/** Answers each request with the next item: a day, or [status, body] for an error. Returns the prompts that were sent. */
function fakeGemini(t, answers) {
  const prompts = [];
  pause.ms = 0;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    prompts.push(JSON.parse(body).contents[0].parts[0].text);
    const next = answers[prompts.length - 1];
    if (Array.isArray(next)) return new Response(next[1], { status: next[0] });
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(next) }] } }] });
  });
  t.mock.method(console, 'warn', () => {});
  return prompts;
}
const long = () => {
  const day = good();
  for (const s of SIGNS) for (const k of ['text', 'optimist', 'pessimist']) day[s][k] = day[s][k].repeat(2).trim();
  return day;
};

test('generateDay keeps good signs and asks again only for the failed ones', async (t) => {
  const first = long(); delete first.leo; first.virgo.pessimist = 'Коротко.';
  const prompts = fakeGemini(t, [first, long()]);
  const day = await generateDay('2026-12-08', 'key', [], ['model-a']);
  assert.deepEqual(Object.keys(day), SIGNS);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /с ключами leo, virgo\./);
});

test('generateDay gives a short text one more chance and then accepts it', async (t) => {
  const short = long(); short.aries.optimist = 'Сегодня состоится важный разговор. '.repeat(11).trim();
  const prompts = fakeGemini(t, [short, { aries: short.aries }]);
  const day = await generateDay('2026-12-08', 'key', [], ['model-b']);
  assert.equal(prompts.length, 2);
  assert.equal(day.aries.optimist, short.aries.optimist);
});

test('generateDay stops at the daily limit and waits out the others', async (t) => {
  const limit = (id) => [429, JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId: id }] }] } })];
  let prompts = fakeGemini(t, [limit('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), long()]);
  await generateDay('2026-12-08', 'key', [], ['model-c']);
  assert.equal(prompts.length, 2);
  t.mock.restoreAll();
  prompts = fakeGemini(t, [limit('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), long(), long()]);
  await assert.rejects(generateDay('2026-12-08', 'key', [], ['model-c']), /HTTP 429/);
  assert.equal(prompts.length, 1);
  // The spare model takes over for a day that has no text yet.
  await generateDay('2026-12-08', 'key', [], ['model-c', 'model-d']);
  assert.equal(prompts.length, 2);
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
  const forms = good(); forms.pisces.optimist = 'Ты {готов/готова} к лучшему дню. '.repeat(16);
  assert.throws(() => validateDay(forms), /формы пола/);
  assert.throws(() => validateDay(null));
});
