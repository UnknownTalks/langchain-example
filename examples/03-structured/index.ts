// Запрос гостя — «Нужен домик на 3 ночи для 2 гостей.»
// Пример ответа — {"place":"домик","nights":3,"guests":2}

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 zod@4.6.7
// node 03-structured.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { HumanMessage, SystemMessage } from "langchain";
import { JsonOutputParser } from "@langchain/core/output_parsers";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { z } from "zod";
import { FakeListChatModel } from "@langchain/core/utils/testing";

// #region Подробный пример
export class LessonError extends Error {}

// 1. Описываем заявку
// Для брони нужны тип жилья, число ночей и гостей. Задаём допустимые значения в Zod.
export const stay = z.object({
  place: z.enum(["домик", "палатка"]),
  nights: z.number().int().min(1).max(30),
  guests: z.number().int().min(1).max(12),
}).strict();

export type Stay = z.infer<typeof stay>;

export async function extract(model: BaseChatModel, question: string, config?: RunnableConfig): Promise<Stay> {
  // 2. Просим модель заполнить поля
  // Указываем формат JSON и просим вернуть null, если гость пропустил поле.
  const reply = await model.invoke([
    new SystemMessage('Извлеки параметры проживания. Верни только JSON с полями ' +
      'place ("домик" или "палатка"), nights (число ночей), guests (число гостей). ' +
      'Если значения нет, используй null. Сохрани реальные числа из запроса.'),
    new HumanMessage(question),
  ], config);

  // 3. Проверяем ответ
  // Парсер разбирает текст, а схема проверяет значения. Даже корректный JSON может содержать 35 ночей.
  const data = await new JsonOutputParser().parse(reply.text).catch(() => null);
  const result = stay.safeParse(data);
  if (!result.success) throw new LessonError(
    "Укажите домик или палатку, от 1 до 30 ночей и от 1 до 12 гостей.");
  return result.data;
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

// Локальная замена модели распознаёт только учебные фразы с числами.
function demo(question: string) {
  const q = question.toLowerCase();
  const stay = {
    place: /домик/.test(q) ? "домик" : /палат/.test(q) ? "палатка" : null,
    nights: Number(q.match(/(\d+)\s*ноч/)?.[1]) || null,
    guests: Number(q.match(/(\d+)\s*гост/)?.[1]) || null,
  };
  return new FakeListChatModel({ responses: [JSON.stringify(stay)] });
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  const question = process.argv[2] ?? "Нужен домик на 3 ночи для 2 гостей.";

  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : demo(question);
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  console.log("Гость", question);
  try {
    // 4. Запускаем разбор заявки
    // Передаём фразу гостя в extract. Показываем проверенные поля или подсказываем, что исправить.
    const booking = await extract(model, question);
    console.log("Проверенные поля", booking);
  } catch (error) {
    if (!(error instanceof LessonError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
