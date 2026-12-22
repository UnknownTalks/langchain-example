// Запрос гостя — «Когда отправляется автобус до лагеря?»
// Пример ответа — Автобус отправляется ежедневно в 09:30 и 17:00. [transfer]

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 @electric-sql/pglite@0.6.4 @electric-sql/pglite-pgvector@0.2.0
// node 11-context.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "langchain";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

type Source = { id: string; title: string; text: string };
type Hit = Source & { score: number };
type Search = (query: string) => Promise<Hit[]>;

// Каждая короткая памятка уже помещается в один фрагмент (chunk).
const documents: Source[] = [
  { id: "cabin", title: "Проживание в домике",
    text: "Домик в лагере «Север» стоит 3200 рублей за ночь. В цену включён завтрак на двоих." },
  { id: "tent", title: "Место для палатки",
    text: "Место для своей палатки стоит 800 рублей за ночь. Питание оплачивается отдельно." },
  { id: "transfer", title: "Трансфер до лагеря",
    text: "Бесплатный автобус отправляется от вокзала Приозёрска ежедневно в 09:30 и 17:00. В пути 40 минут." },
  { id: "arrival", title: "Заезд и выезд",
    text: "Заселение с 14:00, выезд до 12:00. Рюкзаки до заселения можно оставить у администратора." },
  { id: "rental", title: "Прокат снаряжения",
    text: "В пункте проката можно взять спальник за 350 рублей в сутки. Пункт открыт с 08:00 до 20:00." },
  { id: "trail", title: "Маршрут к водопаду",
    text: "Тропа к водопаду начинается у синего указателя. Длина маршрута туда и обратно — 6 км." },
];

// Вектор отмечает наличие групп слов.
// Последний признак не даёт получить нулевой вектор для незнакомого текста.
const terms = [
  /домик|домк|коттедж|дом[ае]?\s/, /палат|кемпинг/, /трансфер|автобус|вокзал|доехать/,
  /заезд|выезд|засел|высел/, /спальник|прокат|снаряжен/, /водопад|троп|маршрут/,
  /завтрак/, /приоз[ёе]рск/,
];

function encode(text: string) {
  return [...terms.map(term => Number(term.test(text.toLowerCase()))), 0.01];
}

// 1. Готовим поиск по памяткам
// Запрос к pgvector вернёт два текста. Бюджет будем применять после поиска.
async function buildStore() {
  // При самостоятельном запуске таблица живёт в памяти процесса.
  const db = new PGlite({ extensions: { vector } });
  await db.query("CREATE EXTENSION IF NOT EXISTS vector");
  await db.query("CREATE TEMP TABLE notes (id text, title text, body text, embedding vector)");
  for (const { id, title, text } of documents) {
    const embedding = JSON.stringify(encode(title + ". " + text));
    await db.query("INSERT INTO notes VALUES ($1, $2, $3, $4::vector)", [id, title, text, embedding]);
  }
  async function search(question: string) {
    const result = await db.query<Hit>(`
      SELECT id, title, body AS text, 1 - (embedding <=> $1::vector) AS score
      FROM notes ORDER BY embedding <=> $1::vector, id LIMIT 2`, [JSON.stringify(encode(question))]);
    return result.rows;
  }
  return { search, close: () => db.close() };
}

// #region Подробный пример
export async function context(
  model: BaseChatModel, question: string, search: Search, limit = 150, config?: RunnableConfig,
) {
  const hits = await search(question);

  // 2. Расставляем приоритеты
  // Сначала идут найденные документы по убыванию сходства. В конце добавляем реплику из истории.
  const candidates = [
    ...hits.map(hit => `[${hit.id}] ${hit.text}`),
    "[history] Раньше гость спрашивал, где можно оставить рюкзак.",
  ];

  // 3. Проверяем длину каждого фрагмента
  // Берём только целые фрагменты, которые помещаются вместе с разделителями.
  const selected: string[] = [];
  const parts = [];
  for (const text of candidates) {
    const draft = selected.concat(text).join("\n");
    const included = draft.length <= limit;
    if (included) selected.push(text);
    parts.push({ text, included });
  }

  const content = selected.join("\n");

  // 4. Составляем запрос к модели
  // Передаём отобранный текст в системном сообщении. Вопрос гостя отправляем при любом бюджете.
  const reply = await model.invoke([
    new SystemMessage("Ответь только по памяткам. Сошлись на [id]. " +
      "Если ответа нет, напиши «Нет данных».\nПамятки:\n" + content),
    new HumanMessage(question),
  ], config);
  return {
    answer: reply.text,
    context: { limit, used: content.length, total: candidates.join("\n").length, parts },
  };
}
// #endregion

// #region Демо без ключа и повтор запроса
// При временном лимите Cloud.ru (HTTP 429) LangChain повторит запрос с паузой.
// Ошибку авторизации или исчерпанную квоту сразу передаём вызывающему коду.
function retryRateLimit(error: Error) {
  const rate = classifyRateLimitError(error);
  if (!rate || rate.action === "stop" || rate.reason === "retry_after_too_large") throw error;
  if (rate.retryAfterMs) Object.assign(error, { retryAfterMs: rate.retryAfterMs });
}

function reply(messages: BaseMessage[]) {
  const q = messages.at(-1)!.text.toLowerCase();
  const first = messages[0].text.split("Памятки:\n")[1]?.split("\n")[0];
  const relevant = first && terms.some(t => t.test(q) && t.test(first.toLowerCase()));
  return new AIMessage(relevant ? first : "Нет данных в памятках лагеря.");
}

class DemoModel extends BaseChatModel {
  _llmType() { return "demo"; }

  async _generate(messages: BaseMessage[]) {
    const message = reply(messages);
    return { generations: [{ message, text: message.text }] };
  }
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  const question = process.argv[2] ?? "Когда отправляется автобус до лагеря?";

  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : new DemoModel({});
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  const limit = Number(process.argv[3] ?? 150);
  const store = await buildStore();
  try {
    // 5. Проверяем результат с разным бюджетом
    // Сравните 150 символов и ноль. Сама выдача поиска останется прежней, а ответ может измениться.
    const result = await context(model, question, store.search, limit);
    console.table(result.context.parts);
    console.log("Использовано символов", result.context.used, "из", limit);
    console.log("Ответ", result.answer);
  } finally {
    await store.close();
  }
}
