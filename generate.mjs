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
  'настроение и новые дела', 'деньги и покупки', 'общение и новости', 'дом и семья', 'любовь и отдых', 'работа и коллеги',
  'брак и партнёры', 'перемены и общие деньги', 'планы, учёба и поездки', 'карьера и начальство', 'друзья и желания', 'отдых и свои мысли',
];

// Dealt out by day and sign, so that twelve forecasts do not open alike or promise the same thing.
const OPENINGS = [
  'с общей оценки дня: удачный, спокойный или напряжённый', 'с работы', 'с денег', 'с отношений', 'с того, чему лучше посвятить день',
  'с того, чего сегодня лучше избегать', 'с семьи и близких',
];
const EVENTS = [
  'похвала или признание на работе', 'предложение, связанное с работой', 'небольшое поступление денег', 'незапланированная трата',
  'важный разговор с близким человеком', 'спор, в котором лучше уступить', 'решение по делу, которое давно ждёт', 'помощь от коллеги или друга',
  'примирение после размолвки', 'внимание со стороны нового или давнего знакомого', 'перемена планов к лучшему', 'новость от родных или старых друзей',
];

/** Increase after changing the style in buildPrompt: days written in an older style are rewritten, today included. */
const STYLE = 4;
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
  return `Ты составляешь ежедневный гороскоп для массовой газеты, который читают всей страной. Напиши прогноз на ${day} для всех 12 знаков на русском языке.

Манера: классический газетный гороскоп. Простые ясные фразы о том, что волнует каждого: работа, начальство и коллеги, деньги и покупки, любовь, семья, друзья, отдых. Что ждёт человека, что удастся, чего лучше избегать и что делать. Уверенно, доброжелательно, по делу. Читатель должен узнать свою обычную жизнь.

План для каждого знака: с чего начать text, какое событие предсказать и на какие темы влияют планеты, то есть о чём сказать подробнее. Это подсказки для тебя, не переписывай их дословно:
${influences(day)}

Пример text (не копируй его фразы):
"День подходит для работы и договорённостей. Дело, которое долго стояло на месте, наконец сдвинется, и твои старания заметит начальство. Новые обязанности лучше обсудить сразу, а не соглашаться на всё подряд.\\n\\nС деньгами спокойно: возможно небольшое поступление, но крупные покупки разумнее отложить.\\n\\nВ отношениях важнее слушать, чем спорить. В паре поможет откровенный разговор, а если сердце свободно, кто-то из знакомых проявит больше внимания, чем обычно. Вечер хорошо провести с близкими. Совет дня: начни с самого важного дела."
Пример optimist:
"Сегодня получится почти всё, за что возьмёшься. На работе тебя услышат с первого раза, а задача, которой все избегали, решится быстро и принесёт похвалу. Начальство увидит, на кого можно положиться.\\n\\nС деньгами тоже хорошие новости: доход порадует, и на приятную покупку хватит без сожалений.\\n\\nДома тепло и спокойно. Любимый человек сам сделает шаг навстречу, старая обида забудется. Если сердце свободно, новое знакомство легко станет чем-то большим."
Пример pessimist:
"На работе все срочно вспомнят, что ты существуешь. Дел прибавится, благодарности нет, а твоя давняя идея внезапно придёт в голову начальству. Остаётся поздравить начальство.\\n\\nДеньги ведут себя как гости: пришли, посидели и уже собираются уходить. Провожай их помедленнее.\\n\\nВ любви спор о пустяках продлится дольше самих пустяков. Победить можно, но мириться всё равно придётся тебе. Утешает одно: вечером всё это можно будет назвать жизненным опытом."

Требования к каждому знаку:
- headline: главная мысль дня простыми словами, 3-7 слов, до 60 символов, без названия знака и точки в конце. Например: "Удачный день для работы и покупок".
- text: основной прогноз, 500-800 символов, три абзаца, между ними пустая строка (\\n\\n в JSON). Обязательно есть работа, деньги, любовь или семья, а в конце короткий совет. Порядок тем меняй от знака к знаку.
- optimist: тот же день в самом светлом варианте, 500-700 символов, два-три абзаца с пустой строкой между ними. Обязательно есть работа, деньги и отношения. Радостно и щедро, но теми же простыми словами.
- pessimist: тот же день глазами ворчуна, 500-700 символов, два-три абзаца с пустой строкой между ними. Обязательно есть работа, деньги и отношения. Понятный чёрный юмор о начальстве, деньгах, любви и родне, в каждом абзаце шутка. Без нравоучений. Смешно, а не страшно.
- Все три текста рассказывают об одном и том же дне и одном событии.
- Говори общо, без подробностей. Нельзя: профессии и должности кроме начальства и коллег, конкретные предметы, еда, одежда, суммы, точное время, имена, случайные сценки (сантехник, курьер, автобус, поломка, соседи, домашние животные).
- Нельзя поэзию и загадочность: сад, снег, море, огонь, дорога, "свет мечты", "магнетическая сила", "тайные знаки судьбы", "энергия Вселенной". Не украшай, говори прямо.
- Планеты: в большинстве текстов их нет совсем. Можно изредка написать "звёзды советуют" или один раз назвать планету, если это верно. Положения планет в этот день: ${sky(day)}. Не упоминай аспекты, ретроградность, затмения, фазы Луны и номера домов.
- Только "ты", "твой", "тебе". Ни разу не пиши "вы", "ваш", "вам".
- Канцелярит запрещён: "сфера", "область", "активизирует", "стимулирует", "выходит на первый план", "концентрирует", "акцентирует", "ресурсы", "профессиональная деятельность", "продуктивность", "перспективы". Скажи то же простыми словами.
- Событие дня из плана вплети в text своими словами. Оно должно быть таким, чтобы вечером можно было сказать, сбылось оно или нет.
- В любви помни и о тех, кто в паре, и о тех, кто пока без пары, но не в каждом тексте одинаковыми словами.
- Пол читателя неизвестен. Пиши о читателе в настоящем и будущем времени, чтобы слова не зависели от пола. Если без такого слова не обойтись, дай обе формы в фигурных скобках, сначала мужскую, потом женскую, каждое слово целиком. Если формы одинаковые, скобки не нужны. Правильно: "ты {готов|готова}", "{сам|сама}", "ты {забыл|забыла}". Неправильно: "забыл{а|а}", "забыл(а)", "ты забыл". Больше нигде фигурные скобки и вертикальную черту внутри текстов не используй.
- love, money, energy: целые числа от 1 до 5, разные у разных знаков. Они должны соответствовать тексту.
- Знаки не должны повторять друг друга ни событиями, ни построением фраз. Не начинай тексты одинаково.
- Грамотный русский язык. Перечитай каждый текст и исправь опечатки, несуществующие слова и неверные падежи.
- Нельзя: здоровье, лекарства и диагнозы, смерть, беременность, советы по инвестициям, кредитам и ставкам, политика, религия, запугивание, имена реальных астрологов. О самочувствии можно сказать только так: сил много или пора отдохнуть.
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
    const optimist = checkText(`${sign} optimist`, f.optimist, 350, 1200);
    const pessimist = checkText(`${sign} pessimist`, f.pessimist, 350, 1200);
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
