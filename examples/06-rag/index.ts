// Запрос гостя — «Во сколько отправляется автобус до лагеря?»
// Пример ответа — Автобус от вокзала Приозёрска отправляется каждый день в 09:30 и 17:00. [transfer]

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 @langchain/core@1.5.6 langchain@1.6.13 @electric-sql/pglite@0.6.4 @electric-sql/pglite-pgvector@0.2.0 pg@8.23.1
// node 06-rag.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "langchain";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Client } from "pg";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";

type Source = { id: string; title: string; text: string };
type Hit = Source & { score: number };
type Search = (query: string) => Promise<Hit[]>;

// 1. Собираем справочник
// Каждая памятка — отдельный фрагмент. По его id гость сможет проверить источник.
export const documents: Source[] = [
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
export const terms = [
  /домик|домк|коттедж|дом[ае]?\s/, /палат|кемпинг/, /трансфер|автобус|вокзал|доехать/,
  /заезд|выезд|засел|высел/, /спальник|прокат|снаряжен/, /водопад|троп|маршрут/,
  /завтрак/, /приоз[ёе]рск/,
];

function encode(text: string) {
  return [...terms.map(term => Number(term.test(text.toLowerCase()))), 0.01];
}

// 2. Определяем вектор текста
// В этом примере признаки отмечают группы слов. Для вопроса и памяток используем одну функцию.
export const localEmbeddings: EmbeddingsInterface = {
  embedDocuments: async texts => texts.map(encode),
  embedQuery: async text => encode(text),
};

async function connect(url?: string) {
  if (url) {
    const db = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
    await db.connect();
    return {
      query: (sql: string, params?: unknown[]) => db.query<Hit>(sql, params),
      close: () => db.end(),
    };
  }
  const db = new PGlite({ extensions: { vector } });
  return {
    query: (sql: string, params?: unknown[]) => db.query<Hit>(sql, params),
    close: () => db.close(),
  };
}

// 3. Готовим таблицу pgvector
// Создаём временную таблицу и сохраняем для каждой памятки текст и вектор.
export async function buildStore(embeddings: EmbeddingsInterface, url?: string) {
  const db = await connect(url);
  try {
    await db.query("CREATE EXTENSION IF NOT EXISTS vector");
    // У каждой сессии своя таблица. Размерность задаёт выбранная модель.
    await db.query(`CREATE TEMP TABLE camp_docs (
      id text PRIMARY KEY, title text, text text, embedding vector
    )`);

    // Один документ даёт одну строку таблицы и один вектор для сравнения.
    const texts = documents.map(doc => doc.title + ". " + doc.text);
    const vectors = await embeddings.embedDocuments(texts);
    for (const [i, doc] of documents.entries()) {
      await db.query("INSERT INTO camp_docs VALUES ($1, $2, $3, $4::vector)",
        [doc.id, doc.title, doc.text, JSON.stringify(vectors[i])]);
    }

    // 4. Находим два ближайших текста
    // Сортируем по косинусному расстоянию. Оператор <=> сравнивает векторы в SQL.
    async function search(query: string) {
      // Используем тот же способ представления текста, что и при загрузке документов.
      const vector = await embeddings.embedQuery(query);
      // <=> даёт косинусное расстояние. Чем оно меньше, тем ближе текст.
      const result = await db.query(`
        SELECT id, title, text, 1 - (embedding <=> $1::vector) AS score
        FROM camp_docs
        ORDER BY embedding <=> $1::vector, id
        LIMIT 2`, [JSON.stringify(vector)]);
      return result.rows;
    }

    return { search, close: db.close };
  } catch (error) {
    await db.close();
    throw error;
  }
}

// #region Подробный пример
// 5. Добавляем памятки к вопросу
// Передаём модели найденные фрагменты с метками источников. Просим сообщить, если данных мало.
export async function rag(model: BaseChatModel, question: string, search: Search, config?: RunnableConfig) {
  const hits = await search(question);
  const context = hits.map(doc => `[${doc.id}] ${doc.text}`).join("\n");
  if (import.meta.main) console.log("Передаём модели\n" + context);

  const prompt = ChatPromptTemplate.fromMessages([
    ["system", "Отвечай только по памяткам лагеря «Север». Укажи источник в [скобках]. " +
      "Если ответа нет, скажи «Нет данных».\nПамятки:\n{context}"],
    ["human", "{question}"],
  ]);

  const answer = await prompt.pipe(model).invoke({ question, context }, config);
  return answer.text;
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
  const question = process.argv[2] ?? "Во сколько отправляется автобус до лагеря?";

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

  // Загружаем шесть памяток в pgvector. Без DATABASE_URL база работает в памяти.
  const store = await buildStore(localEmbeddings, process.env.DATABASE_URL);
  try {
    console.log("Вопрос", question);

    // 6. Запускаем поиск и проверяем ответ
    // Сверьте время автобуса с памяткой [transfer]. Затем попробуйте вопрос про Wi-Fi.
    const answer = await rag(model, question, store.search);
    console.log("Ответ", answer);
  } finally {
    await store.close();
  }
}
