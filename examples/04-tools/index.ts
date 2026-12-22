// Запрос гостя — «Ночь стоит 2400 ₽. Сколько стоят 3 ночи?»
// Пример ответа — {"total":7200}

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 zod@4.6.7 @langchain/core@1.5.6
// node 04-tools.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, HumanMessage, SystemMessage, tool, type BaseMessage } from "langchain";
import { z } from "zod/v3";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";

// #region Подробный пример
// 1. Описываем калькулятор
// Функция умножает цену на число ночей. В схеме задаём границы обоих аргументов.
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

export async function callTool(model: BaseChatModel, question: string, config?: RunnableConfig) {
  // 2. Показываем функцию модели
  // Метод bindTools добавляет к запросу имя, описание и схему аргументов калькулятора.
  const planner = model.bindTools!([calculateCost]);
  const answer = await planner.invoke([
    new SystemMessage("Для расчёта вызови calculate_cost. Если данных мало, уточни их."),
    new HumanMessage(question),
  ], config);

  // 3. Читаем решение модели
  // В tool_calls ищем имя функции и числа. Если цены нет, модель может задать вопрос.
  const call = answer.tool_calls?.[0];
  if (!call) return answer.text;
  if (call.name !== calculateCost.name) throw new Error("Неизвестный инструмент");
  if (import.meta.main) console.log("Модель выбрала", call.name, call.args);

  // 4. Выполняем расчёт
  // Метод invoke инструмента проверяет аргументы и запускает умножение в TypeScript.
  const result = await calculateCost.invoke(call, config);
  return result.text;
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
  // Числа извлекаем по простым шаблонам. Считает инструмент в обоих режимах.
  const q = messages.find(m => m.type === "human")!.text.toLowerCase();
  const price = Number(q.match(/(\d+)\s*(?:₽|руб)/)?.[1]);
  const nights = Number(q.match(/(\d+)\s*ноч/)?.[1]);
  const result = messages.find(m => m.type === "tool");
  if (result) {
    const data = JSON.parse(result.text);
    return new AIMessage(data.error ?? "Стоимость проживания — " + data.total + " ₽.");
  }
  if (!price || !nights) return new AIMessage("Уточните цену за ночь и число ночей.");
  return request("calculate_cost", { price, nights });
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
  const question = process.argv[2] ?? "Ночь стоит 2400 ₽. Сколько стоят 3 ночи?";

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

  console.log("Вопрос", question);

  // 5. Задаём вопрос и выводим сумму
  // Запускаем callTool. В результате получаем JSON с суммой или уточняющий вопрос.
  const result = await callTool(model, question);
  console.log("Результат", result);
}
