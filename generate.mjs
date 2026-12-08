// Keeps horoscopes.json filled for the days ahead. Run daily by GitHub Actions.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Ecliptic, GeoVector } from 'astronomy-engine';

export const SIGNS = [
  'aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo',
  'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces',
];
const SIGNS_RU = [
  'Овен', 'Телец', 'Близнецы', 'Рак', 'Лев', 'Дева',
  'Весы', 'Скорпион', 'Стрелец', 'Козерог', 'Водолей', 'Рыбы',
];
const PLANETS = { Sun: 'Солнце', Moon: 'Луна', Mercury: 'Меркурий', Venus: 'Венера', Mars: 'Марс', Jupiter: 'Юпитер', Saturn: 'Сатурн' };

const DAYS_BACK = 2; // "yesterday" is still needed for the evening vote, in every time zone
const DAYS_AHEAD = 9; // a week of forecasts plus a reserve in case a run fails
const FILE = new URL('./horoscopes.json', import.meta.url);
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.6-flash').split(',');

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

export function buildPrompt(day) {
  return `Ты автор ежедневных гороскопов для мобильного приложения. Напиши прогноз на ${day} для всех 12 знаков на русском языке.

Реальные положения планет в этот день: ${sky(day)}.

Требования к каждому знаку:
- headline: интригующая фраза-совет, 3-7 слов, до 60 символов, без названия знака и точки в конце.
- text: основной прогноз, 2-3 коротких предложения, 120-320 символов. Обращение на "ты". Дай одну конкретную ситуацию, которую вечером можно проверить: сбылось или нет.
- optimist: тот же день глазами неисправимого оптимиста, 2-3 предложения, 120-320 символов. Всё складывается удачно, радостно и чуть преувеличенно.
- pessimist: тот же день глазами ворчливого пессимиста, 2-3 предложения, 120-320 символов. Мелкие бытовые неудачи и чёрный юмор, чтобы было смешно, а не страшно.
- optimist и pessimist не пересказывают text, а показывают другие ситуации.
- Если слово зависит от пола читателя, дай обе формы в фигурных скобках, сначала мужскую, потом женскую, слова целиком: "ты {готов|готова}", "{сам|сама}". Больше нигде фигурные скобки и вертикальную черту внутри текстов не используй.
- love, money, energy: целые числа от 1 до 5, разные у разных знаков.
- Тон headline и text тёплый и живой, с лёгкой иронией. Без штампов вроде "звёзды благоволят". Знаки не должны повторять друг друга.
- Нельзя: здоровье и диагнозы, смерть, беременность, советы по инвестициям, кредитам и ставкам, политика, религия, запугивание.

Ответь только JSON-объектом с ключами ${SIGNS.join(', ')}. Значение каждого ключа: {"headline": string, "text": string, "optimist": string, "pessimist": string, "love": number, "money": number, "energy": number}.`;
}

const GENDER_FORMS = /\{([^{}|]*)\|([^{}|]*)\}/g;

function checkText(name, value, min, max) {
  const text = String(value ?? '').trim();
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
    const text = checkText(`${sign} text`, f.text, 60, 600);
    const optimist = checkText(`${sign} optimist`, f.optimist, 60, 600);
    const pessimist = checkText(`${sign} pessimist`, f.pessimist, 60, 600);
    for (const k of ['love', 'money', 'energy']) {
      if (!Number.isInteger(f[k]) || f[k] < 1 || f[k] > 5) throw new Error(`${sign}: плохая оценка ${k}`);
    }
    day[sign] = { headline, text, optimist, pessimist, love: f.love, money: f.money, energy: f.energy };
  }
  return day;
}

async function ask(model, prompt, key) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  return JSON.parse(parts.filter((p) => !p.thought).map((p) => p.text ?? '').join(''));
}

async function generateDay(day, key) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = MODELS[attempt % MODELS.length].trim();
    try {
      return validateDay(await ask(model, buildPrompt(day), key));
    } catch (e) {
      last = e;
      console.warn(`${day} ${model}: ${e.message}`);
      await sleep(15_000 * (attempt + 1));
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
  const days = {};
  let failed = 0;
  for (let i = -DAYS_BACK; i <= DAYS_AHEAD; i++) {
    const day = dayKey(i);
    // Published days never change: a forecast seen as "tomorrow" must be the same "today".
    if (old.days[day]) {
      days[day] = old.days[day];
    } else if (i >= -1) {
      try {
        days[day] = await generateDay(day, key);
        console.log(`${day}: готово`);
        await sleep(6_000); // stay under the free per-minute limit
      } catch {
        failed++;
      }
    }
  }
  // Save whatever succeeded even when some days failed; the next run fills the gaps.
  await writeFile(FILE, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), days }, null, 1) + '\n');
  if (failed) {
    console.error(`Не удалось создать дней: ${failed}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
