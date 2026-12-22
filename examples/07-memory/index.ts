// После знакомства с Мирой гость спрашивает «Как меня зовут и что я выбрала?»
// Пример ответа — Вас зовут Мира, вы выбрали домик на три ночи.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6
// node 07-memory.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "langchain";
import { InMemoryChatMessageHistory } from "@langchain/core/chat_history";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";

// #region Подробный пример
export async function chat(
  model: BaseChatModel, history: InMemoryChatMessageHistory, question: string, config?: RunnableConfig,
) {
  // 1. Читаем историю диалога
  // В начале беседы история пуста. При следующем обращении здесь будут прошлые реплики.
  const messages = await history.getMessages();
  const human = new HumanMessage(question);

  // 2. Добавляем новый вопрос
  // Помещаем историю между инструкцией и вопросом. Модель получает все сообщения за один вызов.
  const reply = await model.invoke([
    new SystemMessage("Используй историю диалога. Если сведений нет, попроси уточнить. Ответь кратко."),
    ...messages, human,
  ], config);

  // 3. Сохраняем обмен репликами
  // Оставляем последние три пары сообщений гостя и гида. Для этого достаточно шести сообщений.
  const recent = [...messages, human, reply].slice(-6);
  await history.clear();
  await history.addMessages(recent);
  return {
    answer: reply.text,
    memory: recent.map(m => ({ role: m.type, text: m.text })),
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
  const question = messages.at(-1)!.text;
  const fact = messages.find(m => m.type === "human" && /меня зовут \p{L}/iu.test(m.text));
  if (!fact) return new AIMessage("Подскажите ваше имя и предпочтения.");
  return new AIMessage(fact.text === question ? "Запомнил. Спросите меня о выборе." :
      fact.text.replace(/меня зовут/i, "Вас зовут").replace("я выбрала", "вы выбрали"));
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

  // 4. Начинаем беседу
  // Создаём историю и отправляем первую реплику. Гость называет имя и выбирает жильё.
  const history = new InMemoryChatMessageHistory();

  const first = await chat(model, history, "Меня зовут Мира, я выбрала домик на 3 ночи.");
  console.log("Первый обмен", first.memory);

  const question = process.argv[2] ?? "Как меня зовут и что я выбрала?";
  console.log("Второй вопрос", question);

  // 5. Задаём второй вопрос
  // Снова вызываем chat с той же историей. Сравните ответ до и после очистки памяти.
  const second = await chat(model, history, question);
  console.log("Ответ с учётом истории", second.answer);
}
