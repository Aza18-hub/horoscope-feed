// Keeps horoscopes.json filled for the days ahead. Run daily by GitHub Actions.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Ecliptic, GeoVector } from 'astronomy-engine';
import ru from 'dictionary-ru';
import nspell from 'nspell';

export const SIGNS = [
  'aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo',
  'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces',
];
const SIGNS_RU = [
  'Овен', 'Телец', 'Близнецы', 'Рак', 'Лев', 'Дева',
  'Весы', 'Скорпион', 'Стрелец', 'Козерог', 'Водолей', 'Рыбы',
];
const PLANETS = { Sun: 'Солнце', Moon: 'Луна', Mercury: 'Меркурий', Venus: 'Венера', Mars: 'Марс', Jupiter: 'Юпитер', Saturn: 'Сатурн' };

/** What a planet influences, by its distance from the reader's sign (solar houses 1-12). */
const SPHERES = [
  'личность и новые начинания', 'деньги и ценности', 'общение и новости', 'дом и семья', 'любовь и творчество', 'работа и обязанности',
  'партнёрство и брак', 'перемены и общие финансы', 'дальние планы и учёба', 'карьера и признание', 'друзья и мечты', 'уединение и интуиция',
];

// Dealt out by day and sign, so that twelve forecasts do not open alike or promise the same thing.
const OPENINGS = [
  'с настроения, в котором начнётся день', 'с совета', 'с вопроса к читателю', 'с короткой фразы из 2-4 слов',
  'с образа: погода, дорога, море, огонь, сад', 'с планеты, которая сегодня главная', 'с того, что изменилось по сравнению с прошлыми днями',
];
const EVENTS = [
  'разговор, который давно откладывался', 'просьба о помощи', 'похвала от человека, который редко хвалит', 'перемена планов к лучшему',
  'весть от человека из прошлого', 'примирение после размолвки', 'неожиданное приглашение', 'возвращение к заброшенному делу',
  'чужая тайна или откровенность', 'решение, которое наконец созреет', 'спор, который закончится неожиданно', 'новое знакомство или новый взгляд на старого знакомого',
];

/** Increase after changing the style in buildPrompt: days written in an older style are rewritten, today included. */
const STYLE = 3;
/** Increase after improving the proofreading: the days ahead are checked again. */
const PROOF = 2;
const DAYS_BACK = 2; // "yesterday" is still needed for the evening vote, in every time zone
const DAYS_AHEAD = 9; // a week of forecasts plus a reserve in case a run fails
const FILE = new URL('./horoscopes.json', import.meta.url);
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.6-flash,gemini-3.5-flash-lite').split(',');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function dayKey(offset, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10);
}

export function sky(day) {
  const time = new Date(`${day}T12:00:00Z`);
  return Object.entries(PLANETS).map(([body, name]) => {
    const lon = Ecliptic(GeoVector(body, time, true)).elon;
    return `${name}: ${SIGNS_RU[Math.floor(lon / 30) % 12]}`;
  }).join(', ');
}

/** A plan for each sign: the opening, the event and what the planets influence ("Луна — дом и семья"). */
export function influences(day) {
  const planets = sky(day).split(', ').map((x) => x.split(': ')).filter(([name]) => ['Луна', 'Меркурий', 'Венера', 'Марс'].includes(name));
  const n = Math.round(Date.parse(day) / 86400_000);
  return SIGNS_RU.map((sign, i) =>
    `${sign}: начни ${OPENINGS[(n + i) % OPENINGS.length]}; событие дня: ${EVENTS[(n * 5 + i) % EVENTS.length]}; ${planets.map(([name, at]) => `${name} — ${SPHERES[(SIGNS_RU.indexOf(at) - i + 12) % 12]}`).join('; ')}`,
  ).join('\n');
}

/** `neighbours`: the days before and after, whose headlines must not be repeated. */
export function buildPrompt(day, neighbours = []) {
  const used = neighbours.flatMap((d) => SIGNS.map((s) => d[s].headline));
  return `Ты опытный астролог старой школы. Ты ведёшь ежедневный гороскоп, который читают всей страной. Напиши прогноз на ${day} для всех 12 знаков на русском языке.

Реальные положения планет в этот день: ${sky(day)}.

План для каждого знака: с чего начать text, какое событие предсказать и на что влияют планеты. Это подсказки для тебя, не переписывай их дословно:
${influences(day)}

Стиль: классический астролог, которого любят слушать. Уверенный, тёплый, немного торжественный голос, живая разговорная речь, образы и лёгкая загадочность. Он обращается к одному человеку, а не читает доклад. Говори о крупном: отношения, работа, деньги, решения, перемены, внутреннее состояние.

Пример нужного тона (не копируй его фразы):
"Сегодня небо на стороне терпеливых. Луна обостряет чувства, и чужое слово может задеть сильнее обычного. Не отвечай сразу: к вечеру оно покажется пустяком.\\n\\nДело, которое долго стояло на месте, наконец сдвинется, причём поможет тот, с кем ты привычно споришь. С деньгами не торопись, лучшее решение придёт после обеда.\\n\\nДома ждут не подарков, а внимания. Венера смягчает сердца, и одна искренняя фраза растопит долгое молчание. Скажи её {первым|первой}."
Пример pessimist: "Марс требует подвигов, Луна просит оставить её в покое, а разбираться с ними придётся тебе. Чужое упрямство достигнет вершины и водрузит там флаг. Утешает одно: завтра упрямиться начнёт кто-нибудь другой."

Требования к каждому знаку:
- headline: главная мысль дня, 3-7 слов, до 60 символов, без названия знака и точки в конце.
- text: основной прогноз, 500-800 символов, три абзаца, между ними пустая строка (\\n\\n в JSON). В нём есть общий характер дня, дела и деньги, любовь и близкие, а в конце короткий совет. Порядок тем меняй от знака к знаку. Чередуй короткие и длинные предложения.
- Только "ты", "твой", "тебе". Ни разу не пиши "вы", "ваш", "вам".
- Канцелярит запрещён: "сфера", "область", "активизирует", "стимулирует", "направляет внимание", "выходит на первый план", "концентрирует", "акцентирует", "ресурсы", "профессиональная деятельность", "продуктивность", "перспективы". Скажи то же простыми словами.
- Не начинай каждый абзац с планеты. Одна или две планеты на весь text, и каждая что-то делает: торопит, мирит, дразнит, бережёт.
- Событие дня из плана вплети в text естественно, своими словами. Оно должно быть таким, чтобы вечером можно было сказать, сбылось оно или нет.
- optimist: тот же день в самом светлом варианте, 200-400 символов. Тот же астролог, но воодушевлённый, щедрый на похвалу и красивые образы.
- pessimist: тот же день в самом ворчливом варианте, 200-400 символов. Астролог устал от планет и людей и шутит об этом. В каждом тексте должна быть настоящая шутка: неожиданное сравнение, самоирония или планеты с человеческими слабостями. Без нравоучений и советов вроде "сохраняй спокойствие". Смешно, а не страшно.
- Запрещены мелкие бытовые сценки и случайные подробности: сантехник, курьер, автобус, посуда, еда, одежда, потерянные вещи, зарядка, поломки, скидки, соседи, домашние животные. Это касается всех трёх текстов.
- Астрология должна быть верной: используй только положения и сферы, данные выше. Не выдумывай аспекты, ретроградность, затмения и фазы Луны. Не называй номера домов. У разных знаков бери по возможности разные планеты.
- Пол читателя неизвестен. Пиши о читателе в настоящем и будущем времени, чтобы слова не зависели от пола. Если без такого слова не обойтись, дай обе формы в фигурных скобках, сначала мужскую, потом женскую, каждое слово целиком. Если формы одинаковые, скобки не нужны. Правильно: "ты {готов|готова}", "{сам|сама}", "ты {забыл|забыла}". Неправильно: "забыл{а|а}", "забыл(а)", "ты забыл". Больше нигде фигурные скобки и вертикальную черту внутри текстов не используй.
- love, money, energy: целые числа от 1 до 5, разные у разных знаков. Они должны соответствовать тексту.
- Знаки не должны повторять друг друга ни событиями, ни построением фраз. Не начинай тексты одинаково.
- Грамотный русский язык. Перечитай каждый текст и исправь опечатки, несуществующие слова и неверные падежи.
- Нельзя: здоровье и диагнозы, смерть, беременность, советы по инвестициям, кредитам и ставкам, политика, религия, запугивание, имена реальных астрологов.
${used.length ? `\nЗаголовки соседних дней, не повторяй их: ${used.join('; ')}.\n` : ''}
Ответь только JSON-объектом с ключами ${SIGNS.join(', ')}. Значение каждого ключа: {"headline": string, "text": string, "optimist": string, "pessimist": string, "love": number, "money": number, "energy": number}.`;
}

const GENDER_FORMS = /\{([^{}|]*)\|([^{}|]*)\}/g;

/** Models sometimes put only the ending in braces: "забыл{а|а}", "готов{ый|ая}". Makes both words whole; "{можешь|можешь}" becomes one word. */
export function wholeWords(text) {
  return text.replace(/([а-яё]*)\{([^{}|]*)\|([^{}|]*)\}([а-яё]*)/gi, (_, start, m, f, end) =>
    !start && !end && m === f ? m : start && m === f ? `{${start}${end}|${start}${f}${end}}` : `{${start}${m}${end}|${start}${f}${end}}`,
  );
}

function checkText(name, value, min, max) {
  const text = wholeWords(String(value ?? '').trim()).replace(/\s*\n\s*/g, '\n\n');
  const plain = text.replace(GENDER_FORMS, '$1');
  if (/[{}|]/.test(plain)) throw new Error(`${name}: сломаны формы пола`);
  if (plain.length < min || plain.length > max) throw new Error(`${name}: плохая длина`);
  if (!/[а-яё]/i.test(plain)) throw new Error(`${name}: текст не на русском`);
  return text;
}

export function validateDay(value) {
  const day = {};
  for (const sign of SIGNS) {
    const f = value?.[sign];
    if (!f) throw new Error(`нет знака ${sign}`);
    const headline = checkText(`${sign} headline`, f.headline, 5, 90).replace(/\.$/, '');
    const text = checkText(`${sign} text`, f.text, 350, 1200);
    const optimist = checkText(`${sign} optimist`, f.optimist, 120, 800);
    const pessimist = checkText(`${sign} pessimist`, f.pessimist, 120, 800);
    for (const k of ['love', 'money', 'energy']) {
      if (!Number.isInteger(f[k]) || f[k] < 1 || f[k] > 5) throw new Error(`${sign}: плохая оценка ${k}`);
    }
    day[sign] = { headline, text, optimist, pessimist, love: f.love, money: f.money, energy: f.energy };
  }
  return day;
}

const FIELDS = ['headline', 'text', 'optimist', 'pessimist'];
/** Correct words that the dictionary lacks, and the "i" of "точки над i". */
const KNOWN = new Set(['i', 'овне', 'эго', 'перфекционизм']);
let speller;

/** Words missing from the Russian dictionary: mostly typos, sometimes just rare words. */
export function unknownWords(text) {
  speller ??= nspell(Buffer.from(ru.aff), Buffer.from(ru.dic));
  const words = new Set(text.match(/\p{L}+/gu) ?? []);
  return [...words].filter((w) => !KNOWN.has(w.toLowerCase()) && !speller.correct(w) && !speller.correct(w.toLowerCase()));
}

const suspectsOf = (day) => SIGNS.flatMap((s) => FIELDS.flatMap((k) => unknownWords(day[s][k]).map((w) => `${s}.${k}: ${w}`)));

/** The second pass: only the texts that still contain unknown words, with a decision on each word. */
export function buildWordsPrompt(day) {
  const suspects = suspectsOf(day);
  const texts = [...new Set(suspects.map((x) => x.split(':')[0]))].map((at) => {
    const [s, k] = at.split('.');
    return `${at}: ${JSON.stringify(day[s][k])}`;
  });
  return `Ты корректор русского языка. В гороскопах остались слова, которых нет в словаре. Реши про каждое слово из списка: это опечатка или правильное редкое слово.

Слова:
${suspects.join('\n')}

Для каждой опечатки, несуществующей формы и иностранного слова дай исправление, подходящее по смыслу и падежу. Например: "ждя" → "ожидая", "согреющим" → "согревающим". Правильные редкие слова и разговорные слова не трогай. Остальной текст не меняй.

Тексты:
${texts.join('\n')}

Ответь только JSON-объектом {"fixes": [{"sign": string, "field": string, "wrong": string, "right": string}]}. sign и field — части до и после точки, например "leo" и "text". wrong — само слово точно как в тексте. right — чем его заменить. Если все слова правильные, верни {"fixes": []}.`;
}

export function buildProofPrompt(day) {
  const texts = Object.fromEntries(SIGNS.map((s) => [s, Object.fromEntries(FIELDS.map((k) => [k, day[s][k]]))]));
  const suspects = suspectsOf(day);
  return `Ты корректор русского языка. Найди в гороскопах ошибки и предложи точечные исправления.

Исправляй только:
- опечатки и несуществующие слова;
- неверные падежи, согласование, слитное и раздельное написание;
- иностранные слова посреди русского текста;
- обращение на "вы" вместо "ты";
- прошедшее время или краткое прилагательное о читателе только в мужском роде: дай обе формы, например "ты забыл" → "ты {забыл|забыла}".

Стиль, содержание, порядок слов и шутки не меняй. Запись {готов|готова} — это мужская и женская форма, она правильная; внутри неё тоже бывают опечатки. Букву "е" вместо "ё" ошибкой не считай.
${suspects.length ? `\nЭтих слов нет в словаре. Проверь каждое: это либо опечатка, либо просто редкое слово.\n${suspects.join('\n')}\n` : ''}
Тексты:
${JSON.stringify(texts)}

Ответь только JSON-объектом {"fixes": [{"sign": string, "field": string, "wrong": string, "right": string}]}. wrong — точная цитата из текста, от 1 до 6 слов, которая встречается в нём один раз. right — чем её заменить. Если ошибок нет, верни {"fixes": []}.`;
}

/** Applies small corrections only; anything doubtful is skipped, so proofreading can never spoil a text. */
export function applyFixes(day, fixes) {
  const next = structuredClone(day);
  let applied = 0;
  for (const fix of Array.isArray(fixes) ? fixes : []) {
    const { sign, field, wrong, right } = fix ?? {};
    if (!SIGNS.includes(sign) || !FIELDS.includes(field) || typeof wrong !== 'string' || typeof right !== 'string') continue;
    if (!wrong.trim() || !right.trim() || wrong === right || /\n/.test(wrong + right)) continue;
    // Both gender forms take more room than one.
    const room = /\{/.test(right) && !/\{/.test(wrong) ? 30 : 10;
    if (wrong.length > 100 || Math.abs(right.length - wrong.length) > room) continue;
    const before = unknownWords(wrong);
    if (unknownWords(right).some((w) => !before.includes(w))) continue;

    const quote = new RegExp(`(?<![а-яё])${wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![а-яё])`, 'gi');
    const places = [...next[sign][field].matchAll(quote)].filter((m) => m[0] === wrong);
    if (places.length !== 1) continue;
    const at = places[0].index;
    const text = next[sign][field].slice(0, at) + right + next[sign][field].slice(at + wrong.length);
    // Nested or broken braces.
    if (/[{}|]/.test(text.replace(GENDER_FORMS, '$1'))) continue;
    next[sign][field] = text;
    applied++;
  }
  return { day: validateDay(next), applied };
}

async function ask(model, prompt, key) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  return JSON.parse(parts.filter((p) => !p.thought).map((p) => p.text ?? '').join(''));
}

async function generateDay(day, key, neighbours, models) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = models[attempt % models.length].trim();
    try {
      return validateDay(await ask(model, buildPrompt(day, neighbours), key));
    } catch (e) {
      last = e;
      console.warn(`${day} ${model}: ${e.message}`);
      await sleep(15_000 * (attempt + 1));
    }
  }
  throw last;
}

async function proofread(day, key, prompt) {
  let last;
  for (const model of MODELS) {
    try {
      const { fixes } = await ask(model.trim(), prompt, key);
      if (!Array.isArray(fixes)) throw new Error('нет списка исправлений');
      return applyFixes(day, fixes);
    } catch (e) {
      last = e;
      console.warn(`Проверка, ${model.trim()}: ${e.message}`);
      await sleep(10_000);
    }
  }
  throw last;
}

async function main() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Не задан GEMINI_API_KEY');

  const old = JSON.parse(await readFile(FILE, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return '{"days":{}}';
    throw e;
  }));
  // Published days change only with the style or to fix a typo: a forecast seen as "tomorrow" must be the same "today".
  const days = {};
  const styles = {};
  const proofed = {};
  const missing = [];
  for (let i = -DAYS_BACK; i <= DAYS_AHEAD; i++) {
    const day = dayKey(i);
    if (old.days[day]) {
      days[day] = old.days[day]; // stays published until the new text is ready
      styles[day] = old.styles?.[day] ?? 1;
      if (old.proofed?.[day]) proofed[day] = old.proofed[day];
    }
    if (old.days[day] ? i >= 0 && styles[day] !== STYLE : i >= -1) missing.push(day);
  }
  const save = () => {
    const sorted = Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1)));
    return writeFile(FILE, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), styles, proofed, days: sorted }, null, 1) + '\n');
  };

  await save();
  let failed = 0;
  // Days without any text come first.
  missing.sort((a, b) => !!days[a] - !!days[b]);
  for (const day of missing) {
    // A day that already has a text waits for the best model instead of being rewritten by the spare one.
    const models = days[day] ? MODELS.slice(0, 1) : MODELS;
    try {
      const near = [-1, 1].map((n) => dayKey(n, new Date(`${day}T00:00:00Z`)));
      days[day] = await generateDay(day, key, near.filter((d) => styles[d] === STYLE).map((d) => days[d]), models);
      styles[day] = STYLE;
      delete proofed[day];
    } catch (e) {
      failed++;
      if (models.length === 1 && e.message.startsWith('HTTP 429')) {
        console.error('Дневной лимит исчерпан, остальные дни перепишет следующий запуск');
        break;
      }
      continue;
    }
    // Saved after every day, so a run stopped by the time limit keeps its progress.
    await save();
    console.log(`${day}: готово`);
    await sleep(6_000); // stay under the free per-minute limit
  }
  // A day that could not be proofread stays published as it is, and the next run tries again.
  for (const day of Object.keys(days).sort().filter((d) => d >= dayKey(0) && proofed[d] !== PROOF)) {
    try {
      let applied = 0;
      for (const build of [buildProofPrompt, buildWordsPrompt]) {
        if (build === buildWordsPrompt && !suspectsOf(days[day]).length) break;
        const result = await proofread(days[day], key, build(days[day]));
        days[day] = result.day;
        applied += result.applied;
        await save();
        await sleep(6_000);
      }
      proofed[day] = PROOF;
      await save();
      console.log(`${day}: проверено, исправлено ${applied}. Нет в словаре: ${suspectsOf(days[day]).join(', ') || 'всё есть'}`);
    } catch (e) {
      console.warn(`${day}: проверка отложена до следующего запуска`);
      if (e.message.startsWith('HTTP 429')) break;
    }
  }
  if (failed) {
    console.error(`Не удалось создать дней: ${failed}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
