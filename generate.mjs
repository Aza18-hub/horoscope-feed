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
  'с того, чего сегодня лучше избегать', 'с семьи и близких', 'с настроения', 'с общения с людьми', 'с планов и решений', 'с домашних дел',
];
const EVENTS = [
  'похвала или признание на работе', 'предложение, связанное с работой', 'небольшое поступление денег', 'незапланированная трата',
  'важный разговор с близким человеком', 'спор, в котором лучше уступить', 'решение по делу, которое давно ждёт', 'помощь от коллеги или друга',
  'примирение после размолвки', 'внимание со стороны нового или давнего знакомого', 'перемена планов к лучшему', 'новость от родных или старых друзей',
  'домашнее дело, которое наконец удастся закончить', 'неожиданное приглашение', 'свободное время, которого не ждали', 'просьба о помощи',
  'удачная покупка',
];

/** Increase after changing the style in buildPrompt: days written in an older style are rewritten, today included. */
const STYLE = 5;
/** Increase after improving the proofreading: the days ahead are checked again. */
const PROOF = 2;
const DAYS_BACK = 2; // "yesterday" is still needed for the evening vote, in every time zone
const DAYS_AHEAD = 10; // the week below plus two days that can wait for the best model
const WEEK = 8; // the app shows 7 days ahead, and east of Greenwich the next day starts before the next run
const FILE = new URL('./horoscopes.json', import.meta.url);
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.6-flash,gemini-3.5-flash-lite').split(',').map((m) => m.trim());
const MIN_LENGTH = 350; // shorter texts are rejected
const GOOD_LENGTH = 400; // shorter texts are worth one more request
// The workflow stops the job after 60 minutes. The rest is done by the next run.
const WRITE_MINUTES = 35;
const PROOF_MINUTES = 45;

/** Models whose daily limit is used up: asking them again in this run is a waste of time. */
const spent = new Set();
/** Pause before a repeated request, multiplied by its number. Tests set it to 0. */
export const pause = { ms: 15_000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function dayKey(offset, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10);
}

/** The spare model writes worse, so it is used only for a day that readers would otherwise see empty. */
export const modelsFor = (day, hasText, now) => (!hasText && day <= dayKey(WEEK, now) ? MODELS : MODELS.slice(0, 1));

/** Days that readers need, yesterday's vote included, and that have no text. */
export const emptyDays = (days, now) => Array.from({ length: WEEK + 2 }, (_, i) => dayKey(i - 1, now)).filter((d) => !days[d]);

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
    `${sign}: начни ${OPENINGS[(n + i) % OPENINGS.length]}; предскажи: ${EVENTS[(n * 5 + i) % EVENTS.length]}; ${planets.map(([name, at]) => `${name} — ${SPHERES[(SIGNS_RU.indexOf(at) - i + 12) % 12]}`).join('; ')}`,
  ).join('\n');
}

/** `neighbours`: the days before and after, whose headlines must not be repeated. `signs`: the ones still to be written. */
export function buildPrompt(day, neighbours = [], signs = SIGNS) {
  const used = neighbours.flatMap((d) => SIGNS.map((s) => d[s].headline));
  const plan = influences(day).split('\n').filter((_, i) => signs.includes(SIGNS[i])).join('\n');
  return `Ты составляешь ежедневный гороскоп для массовой газеты, который читают всей страной. Напиши прогноз на ${day} на русском языке для знаков: ${signs.map((s) => SIGNS_RU[SIGNS.indexOf(s)]).join(', ')}.

Манера: классический газетный гороскоп. Простые ясные фразы о житейских вещах, понятных каждому: дела, работа, дом, семья, друзья, любовь, деньги, покупки, планы, решения, разговоры с людьми, отдых, настроение. Что ждёт человека, что удастся, чего лучше избегать и что делать. Уверенно, доброжелательно, по делу. Читатель должен узнать свою обычную жизнь.

Темы: в одном гороскопе две-три темы, самые важные для знака в этот день. Не перечисляй каждый раз работу, деньги и любовь: если темы нет в плане или она не главная, просто не упоминай её. Наборы тем у разных знаков разные.

План для каждого знака: с чего начать text, что предсказать и какие темы подсказывают планеты. Из этих тем возьми одну-две, остальные пропусти. Это подсказки для тебя, не переписывай их дословно:
${plan}

Примеры показывают манеру и длину: пиши не короче их. Их фразы и темы не копируй.
Пример text:
"Спокойный день, когда лучше закончить старое, чем начинать новое. Дело, которое давно откладывалось, пойдёт легче, чем кажется, и к вечеру одной заботой станет меньше. Не берись за всё сразу и не бойся попросить о помощи.\\n\\nКто-то из близких захочет обсудить важный вопрос. Выслушай до конца и не спеши с советом: сегодня твоё спокойствие дороже правоты. После этого разговора дома станет спокойнее.\\n\\nВечером появится время для себя, не отдавай его чужим просьбам. Совет дня: меньше обещай, больше успеешь."
Пример optimist:
"Сегодня всё складывается в твою пользу, даже то, на что уже не было надежды. Люди вокруг приветливы, нужный ответ приходит вовремя, а старое дело наконец решается без спешки и нервов.\\n\\nБлизкие сами предложат помощь, и разговор, который давно откладывался, закончится улыбками. Впереди вечер без забот, когда можно заняться тем, что нравится. День завершится с мыслью, что таких дней должно быть больше, и завтра будет не хуже."
Пример pessimist:
"Старое дело сегодня сдвинется с места, но только для того, чтобы показать, сколько в нём ещё работы. Помощь предложат все, кто точно не сможет помочь.\\n\\nБлизкие захотят поговорить о важном именно тогда, когда тебе меньше всего этого хочется. Спорить бесполезно: их больше, и они помнят всё, что ты {говорил|говорила} раньше. Свободный вечер тоже будет, но узнаешь ты об этом, когда он закончится. Зато есть чем гордиться: день прожит, и почти никто не обиделся."

Требования к каждому знаку:
- headline: главная мысль дня простыми словами, 3-7 слов, до 60 символов, без названия знака и точки в конце. Например: "Удачный день для старых дел".
- text: основной прогноз, 500-800 символов, два-три абзаца, между ними пустая строка (\\n\\n в JSON). В конце короткий совет.
- optimist: тот же день в самом светлом варианте, 400-600 символов: 5-8 предложений, два абзаца с пустой строкой между ними. Те же темы, что в text. Радостно и щедро, но теми же простыми словами.
- pessimist: тот же день глазами ворчуна, 400-600 символов: 5-8 предложений, два абзаца с пустой строкой между ними. Те же темы, что в text. Понятный чёрный юмор о житейских делах и людях вокруг, в каждом абзаце шутка. Шути о поступках людей, а не о вещах. Без нравоучений. Смешно, а не страшно.
- Текст короче 400 символов считается незаконченным. Допиши его до нужной длины.
- Все три текста рассказывают об одном и том же дне и одном событии.
- Говори общо, без подробностей. Нельзя: профессии и должности кроме начальства и коллег, конкретные предметы, книги и бумаги, посуда, еда и напитки, одежда, суммы, точное время, имена, случайные сценки (сантехник, курьер, автобус, поломка, соседи, домашние животные).
- Нельзя поэзию и загадочность: сад, снег, море, огонь, дорога, "свет мечты", "магнетическая сила", "тайные знаки судьбы", "энергия Вселенной". Не украшай, говори прямо.
- Планеты: в большинстве текстов их нет совсем. Можно изредка написать "звёзды советуют" или один раз назвать планету, если это верно. Положения планет в этот день: ${sky(day)}. Не упоминай аспекты, ретроградность, затмения, фазы Луны и номера домов.
- Только "ты", "твой", "тебе". Ни разу не пиши "вы", "ваш", "вам".
- Канцелярит запрещён: "сфера", "область", "активизирует", "стимулирует", "выходит на первый план", "концентрирует", "акцентирует", "ресурсы", "профессиональная деятельность", "продуктивность", "перспективы". Скажи то же простыми словами.
- То, что в плане стоит после "предскажи", вплети в text своими словами, каждый раз по-новому. Не пиши "событие дня", "событием дня станет". Предсказание должно быть таким, чтобы вечером можно было сказать, сбылось оно или нет.
- Если пишешь о любви, помни и о тех, кто в паре, и о тех, кто пока без пары, но не в каждом тексте одинаковыми словами.
- Пол читателя неизвестен. Пиши о читателе в настоящем и будущем времени, чтобы слова не зависели от пола. Если без такого слова не обойтись, дай обе формы в фигурных скобках, сначала мужскую, потом женскую, каждое слово целиком. Если формы одинаковые, скобки не нужны. Правильно: "ты {готов|готова}", "{сам|сама}", "ты {забыл|забыла}". Неправильно: "забыл{а|а}", "забыл(а)", "ты забыл". Больше нигде фигурные скобки и вертикальную черту внутри текстов не используй.
- love, money, energy: целые числа от 1 до 5, разные у разных знаков. Они должны соответствовать тексту.
- Знаки не должны повторять друг друга ни событиями, ни построением фраз. Не начинай тексты одинаково.
- Грамотный русский язык. Перечитай каждый текст и исправь опечатки, несуществующие слова и неверные падежи.
- Нельзя: здоровье, лекарства и диагнозы, смерть, беременность, советы по инвестициям, кредитам и ставкам, политика, религия, запугивание, имена реальных астрологов. О самочувствии можно сказать только так: сил много или пора отдохнуть.
${used.length ? `\nЗаголовки соседних дней, не повторяй их: ${used.join('; ')}.\n` : ''}
Ответь только JSON-объектом с ключами ${signs.join(', ')}. Значение каждого ключа: {"headline": string, "text": string, "optimist": string, "pessimist": string, "love": number, "money": number, "energy": number}.`;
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

function validateSign(sign, f) {
  if (!f) throw new Error(`нет знака ${sign}`);
  const headline = checkText(`${sign} headline`, f.headline, 5, 90).replace(/\.$/, '');
  const [text, optimist, pessimist] = LONG.map((k) => checkText(`${sign} ${k}`, f[k], MIN_LENGTH, 1200));
  for (const k of ['love', 'money', 'energy']) {
    if (!Number.isInteger(f[k]) || f[k] < 1 || f[k] > 5) throw new Error(`${sign}: плохая оценка ${k}`);
  }
  return { headline, text, optimist, pessimist, love: f.love, money: f.money, energy: f.energy };
}

export function validateDay(value) {
  return Object.fromEntries(SIGNS.map((s) => [s, validateSign(s, value?.[s])]));
}

const LONG = ['text', 'optimist', 'pessimist'];
const shortest = (f) => Math.min(...LONG.map((k) => f[k].replace(GENDER_FORMS, '$1').length));

const FIELDS = ['headline', 'text', 'optimist', 'pessimist'];
/** Correct words that the dictionary lacks, and the "i" of "точки над i". */
const KNOWN = new Set(['i', 'овне', 'эго', 'перфекционизм', 'водолеи', 'водолеев', 'водолеям', 'водолеями', 'водолеях']);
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
  if (!res.ok) {
    const answer = await res.text();
    if (res.status === 429 && /PerDay/i.test(answer)) spent.add(model);
    throw new Error(`HTTP ${res.status}: ${answer.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  const body = await res.json();
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  return JSON.parse(parts.filter((p) => !p.thought).map((p) => p.text ?? '').join(''));
}

/** Good signs are kept, so a repeated request asks only for the ones that failed. */
export async function generateDay(day, key, neighbours, models) {
  const done = {};
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    // A short text gets one more chance, then it is accepted as it is.
    const signs = SIGNS.filter((s) => !done[s] || (attempt < 2 && shortest(done[s]) < GOOD_LENGTH));
    const free = models.filter((m) => !spent.has(m));
    if (!signs.length || !free.length) break;
    if (attempt) await sleep(pause.ms * attempt);
    const model = free[attempt % free.length];
    try {
      const answer = await ask(model, buildPrompt(day, neighbours, signs), key);
      for (const s of signs) {
        try {
          const next = validateSign(s, answer?.[s]);
          if (!done[s] || shortest(next) > shortest(done[s])) done[s] = next;
        } catch (e) {
          last = e;
          console.warn(`${day} ${model}: ${e.message}`);
        }
      }
    } catch (e) {
      last = e;
      console.warn(`${day} ${model}: ${e.message}`);
    }
  }
  if (SIGNS.some((s) => !done[s])) throw last ?? new Error('дневной лимит исчерпан');
  return validateDay(done);
}

async function proofread(day, key, prompt) {
  let last = new Error('дневной лимит исчерпан');
  for (const model of MODELS.filter((m) => !spent.has(m))) {
    try {
      const { fixes } = await ask(model, prompt, key);
      if (!Array.isArray(fixes)) throw new Error('нет списка исправлений');
      return applyFixes(day, fixes);
    } catch (e) {
      last = e;
      console.warn(`Проверка, ${model}: ${e.message}`);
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
  const started = Date.now();
  const late = (minutes) => Date.now() - started > minutes * 60_000;
  // Days without any text come first.
  missing.sort((a, b) => !!days[a] - !!days[b]);
  for (const day of missing) {
    const models = modelsFor(day, !!days[day]);
    if (late(WRITE_MINUTES) || models.every((m) => spent.has(m))) {
      console.log(`${day} и дальше: перепишет следующий запуск`);
      break;
    }
    try {
      const near = [-1, 1].map((n) => dayKey(n, new Date(`${day}T00:00:00Z`)));
      days[day] = await generateDay(day, key, near.filter((d) => styles[d] === STYLE).map((d) => days[d]), models);
      styles[day] = STYLE;
      delete proofed[day];
    } catch {
      console.log(`${day}: не получилось, попробует следующий запуск`);
      continue;
    }
    // Saved after every day, so a run stopped by the time limit keeps its progress.
    await save();
    console.log(`${day}: готово`);
    await sleep(6_000); // stay under the free per-minute limit
  }
  // A day that could not be proofread stays published as it is, and the next run tries again.
  for (const day of Object.keys(days).sort().filter((d) => d >= dayKey(0) && proofed[d] !== PROOF)) {
    if (late(PROOF_MINUTES) || MODELS.every((m) => spent.has(m))) {
      console.log(`${day} и дальше: проверит следующий запуск`);
      break;
    }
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
      console.warn(`${day}: проверка отложена до следующего запуска (${e.message.slice(0, 80)})`);
    }
  }
  // GitHub sends a letter about a failed run, so a run fails only when readers would see an empty day.
  const empty = emptyDays(days);
  if (empty.length) {
    console.error(`Нет текста на дни: ${empty.join(', ')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
