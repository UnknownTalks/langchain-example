// Запрос гостя — «Что такое LangChain? Объясни простыми словами.»
// Пример ответа — LangChain — библиотека, которая помогает подключить модель к данным и инструментам. Например, гид может найти цену в справочнике и вызвать калькулятор.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6
// node 01-model.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { HumanMessage, SystemMessage } from "langchain";
import { FakeListChatModel } from "@langchain/core/utils/testing";

// #region Подробный пример
// 1. Готовим сообщения
// В SystemMessage задаём стиль гида. В HumanMessage передаём вопрос гостя.
export function messagesFor(question: string) {
  const messages = [
    new SystemMessage("Отвечай просто и кратко."),
    new HumanMessage(question),
  ];
  return messages;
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

function demoAnswer(question: string) {
  if (/агент/i.test(question)) return "Агент выбирает следующий шаг, например вызов калькулятора.";
  if (/rag|поиск/i.test(question)) return "RAG добавляет найденные документы в запрос к модели.";
  return "LangChain — библиотека для создания приложений с языковыми моделями и инструментами.";
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  // 2. Выбираем вопрос и модель
  // Берём вопрос из командной строки или готовый пример. Ключ Cloud.ru включает GigaChat.
  const question = process.argv[2] ?? "Что такое LangChain? Объясни простыми словами.";

  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : new FakeListChatModel({ responses: [demoAnswer(question)] });
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  // 3. Собираем запрос
  // Передаём вопрос в messagesFor. Получаем два сообщения для одного запроса.
  const messages = messagesFor(question);
  console.log("Отправляем", messages.map(m => m.text));

  // 4. Вызываем модель
  // invoke отправляет сообщения. await позволяет дождаться ответа перед выводом.
  const reply = await model.invoke(messages);

  // 5. Показываем текст
  // Модель возвращает сообщение со служебными полями. Для чата берём его свойство text.
  console.log(reply.text);
}
