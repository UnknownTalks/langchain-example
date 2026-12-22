// Запрос гостя — «Что взять в поход в дождь?»
// Пример ответа — 1. Наденьте непромокаемую куртку. 2. Уберите вещи в гермомешок. 3. Возьмите запасные носки.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 @langchain/core@1.5.6
// node 02-chain.ts --steps

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { StringOutputParser } from "@langchain/core/output_parsers";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

// #region Подробный пример
// 1. Задаём шаблон памятки
// Гид и формат ответа остаются прежними. Тему и число советов будем менять.
export const prompt = ChatPromptTemplate.fromMessages([
  ["system", "Ты гид лагеря «Север». Дай {count} коротких совета по теме. Пронумеруй их."],
  ["human", "{topic}"],
]);

// 2. Собираем цепочку
// Метод pipe связывает шаблон, модель и парсер. На этом этапе запросов к модели ещё нет.
export function adviceChain(model: BaseChatModel) {
  const chain = prompt
    .pipe(model)
    .pipe(new StringOutputParser());
  return chain;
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

function demo(topic: string, count: number) {
  const q = topic.toLowerCase();
  const tips = /дожд|ливен/.test(q)
      ? ["Наденьте непромокаемую куртку.", "Уберите вещи в гермомешок.",
        "Возьмите запасные носки.", "Накройте рюкзак чехлом."]
      : ["Проверьте прогноз перед выходом.", "Возьмите воду и перекус.",
        "Скачайте карту маршрута для работы без сети.", "Сообщите близким маршрут."];
  const text = tips.slice(0, count).map((tip, i) => (i + 1) + ". " + tip).join("\n");
  return new FakeListChatModel({ responses: [text] });
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  const args = process.argv.slice(2);
  const [topic = "Что взять в поход в дождь?", size = "3"] = args.filter(arg => arg !== "--steps");
  const count = Number(size);
  if (![2, 3, 4].includes(count)) throw new Error("Выберите 2, 3 или 4 совета.");

  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : demo(topic, count);
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  console.log("1. Вход", { topic, count });
  if (args.includes("--steps")) {
    // 3. Подставляем тему и число советов
    // С флагом --steps выполняем операции по очереди. Сначала смотрим готовый промпт.
    const messages = await prompt.invoke({ topic, count });
    console.log("2. Сообщения\n" + messages.toString());

    // 4. Получаем ответ и извлекаем текст
    // Модель возвращает сообщение AIMessage. Парсер берёт из него строку для гостя.
    const reply = await model.invoke(messages);
    console.log("3. Сообщение модели", reply.type, reply.text);
    const text = await new StringOutputParser().invoke(reply);
    console.log("4. Результат", typeof text, text);
  } else {
    const chain = adviceChain(model);

    // 5. Запускаем цепочку целиком
    // Без флага тот же маршрут выполняет chain.invoke. В обоих вариантах модель вызывается один раз.
    const advice = await chain.invoke({ topic, count });
    console.log(advice);
  }
}
