// Запрос гостя — «Сколько стоит домик на 3 ночи?»
// Пример ответа — Домик стоит 3 200 ₽ за ночь. За три ночи получится 9 600 ₽. [cabin]

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 zod@4.6.7 @electric-sql/pglite@0.6.4 @electric-sql/pglite-pgvector@0.2.0
// node 10-agent-loop.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, HumanMessage, SystemMessage, tool, type BaseMessage } from "langchain";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { z } from "zod/v3";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

export class LessonError extends Error {}

type Source = { id: string; title: string; text: string };
type Hit = Source & { score: number };
type Search = (query: string) => Promise<Hit[]>;

// 1. Готовим справочник цен
// Гость может назвать только тип жилья и срок. Недостающий тариф найдём в памятках.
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

// Для самостоятельного запуска держим таблицу pgvector в памяти процесса.
async function buildStore() {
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

// 2. Добавляем калькулятор
// Поиск даст цену одной ночи. Калькулятор умножит её на число ночей.
const calculateCost = tool(
  ({ price, nights }) => JSON.stringify({ total: price * nights }),
  {
    name: "calculate_cost",
    description: "Рассчитать стоимость проживания в рублях. Нужны цена за ночь и число ночей.",
    // LangChain проверит оба числа перед вызовом функции.
    schema: z.object({
      price: z.number().int().positive().max(1_000_000).describe("Цена одной ночи в рублях"),
      nights: z.number().int().min(1).max(30).describe("Число ночей от 1 до 30"),
    }),
  },
);

function campTools(search: Search): StructuredToolInterface[] {
  // 3. Даём модели два инструмента
  // Оборачиваем поиск в search_guide и связываем оба инструмента с моделью через bindTools.
  const findGuide = tool(
    async ({ query }) => JSON.stringify(await search(query)),
    {
      name: "search_guide",
      description: "Поиск фактов и цен в памятках лагеря «Север».",
      schema: z.object({ query: z.string().trim().min(1).max(500) }),
    },
  );

  return [findGuide, calculateCost];
}

// #region Подробный пример
export async function agentLoop(
  model: BaseChatModel, question: string, search: Search, maxTurns = 4, config?: RunnableConfig,
) {
  const tools = campTools(search);
  const planner = model.bindTools!(tools);
  const messages: BaseMessage[] = [
    new SystemMessage(
      "Ты гид лагеря «Север». Факты бери из search_guide, указывай источник [id]. " +
      "Если цены нет в вопросе, сначала найди её. Итог считай через calculate_cost. " +
      "Если гость уже назвал цену, считай без поиска. Если в найденных памятках нет ответа, " +
      "не повторяй поиск и скажи «Нет данных». Не выдумывай факты.",
    ),
    new HumanMessage(question),
  ];

  for (let turn = 0; turn < maxTurns; turn++) {
    // 4. Спрашиваем, что делать дальше
    // Каждый раз передаём историю. Текст без вызова функции завершает цикл. Последний ход оставляем для ответа.
    const answer = await planner.invoke(messages, config);
    const call = answer.tool_calls?.[0];
    if (!call) return answer.text;
    // На последнем шаге уже не хватит вызовов для обработки результата.
    if (turn + 1 === maxTurns) break;

    // Один вызов за итерацию. Проверяем имя, затем LangChain проверяет схему.
    const selected = tools.find(t => t.name === call.name);
    if (!selected) throw new LessonError("Неизвестный инструмент");
    if (!call.id || answer.tool_calls?.length !== 1) {
      throw new LessonError("Недопустимый вызов инструмента.");
    }

    if (import.meta.main) console.log("Шаг", turn + 1, call.name, call.args);

    // 5. Выполняем действие и сохраняем результат
    // Как в уроке 04, передаём весь вызов. LangChain сам создаёт сообщение с результатом.
    const result = await selected.invoke(call, config);
    if (import.meta.main) console.log("Результат инструмента", result.text);
    messages.push(answer, result);
  }
  throw new LessonError("Исчерпан лимит обращений к модели.");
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

function request(name: string, args: Record<string, unknown>) {
  return new AIMessage({
    content: "",
    tool_calls: [{ type: "tool_call", id: crypto.randomUUID(), name, args }],
  });
}

function reply(messages: BaseMessage[]) {
  const question = messages.find(m => m.type === "human")!.text;
  const q = question.toLowerCase();
  const search = messages.find(m => m.type === "tool" && m.name === "search_guide");
  const hits: Hit[] = search ? JSON.parse(search.text) : [];
  const first = hits[0];
  const note = first ? `[${first.id}] ${first.text}` : undefined;
  const nights = Number(q.match(/(\d+)\s*ноч/)?.[1]);
  const rate = (text: string) => Number(text.match(/(\d+)\s*(?:₽|руб|р\.)/)?.[1]);
  const price = rate(q) || rate(note ?? "");
  const cost = messages.find(m => m.type === "tool" && m.name === "calculate_cost");
  if (cost) {
    const { error, total } = JSON.parse(cost.text);
    if (error) return new AIMessage(error);
    return new AIMessage(`Стоимость проживания — ${total} ₽ (${price} ₽ × ${nights}).` +
      (first ? ` [${first.id}]` : ""));
  }
  if (!search && !(nights && price)) {
    return request("search_guide", { query: question });
  }
  if (note && !terms.some(t => t.test(q) && t.test(note.toLowerCase()))) {
    return new AIMessage("Нет данных в памятках лагеря.");
  }
  if (nights && price) {
    return request("calculate_cost", { price, nights });
  }
  return new AIMessage(note ?? "Уточните цену за ночь в рублях и число ночей цифрами.");
}

class DemoModel extends BaseChatModel {
  _llmType() { return "demo"; }
  bindTools() { return this; }

  async _generate(messages: BaseMessage[]) {
    const message = reply(messages);
    return { generations: [{ message, text: message.text }] };
  }
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  const question = process.argv[2] ?? "Сколько стоит домик на 3 ночи?";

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

  const store = await buildStore();
  try {
    console.log("Вопрос", question);

    // 6. Запускаем цикл с лимитом
    // На вопрос про домик нужны поиск, расчёт и ответ. Сравните с вопросом, в котором цена уже указана.
    const answer = await agentLoop(model, question, store.search, 4);
    console.log("Итог", answer);
  } finally {
    await store.close();
  }
}
