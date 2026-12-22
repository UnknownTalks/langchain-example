import { loadEnv } from "./env.ts";
import { localEmbeddings } from "../examples/06-rag/index.ts";
import { cloudRu } from "./cloudru.ts";
import type { Chat as ChatRequest } from "gigachat/interfaces";
import { readFileSync } from "node:fs";
import { Agent } from "node:https";
import { rootCertificates } from "node:tls";
import type { BaseMessage } from "langchain";
import { GigaChat, GigaChatEmbeddings } from "langchain-gigachat";
import { DemoModel } from "./demo.ts";
import { LessonError } from "./lesson.ts";

// В langchain-gigachat 0.0.18 обработчики ошибок печатают весь HTTP-запрос.
// Вызываем тот же SDK без логирования заголовков Authorization.
class Chat extends GigaChat {
  // MCP отдаёт готовую JSON Schema. Путь адаптера для Zod здесь не нужен.
  override formatStructuredToolToGigaChat(tools: Parameters<GigaChat["formatStructuredToolToGigaChat"]>[0]) {
    return super.formatStructuredToolToGigaChat(tools?.map(tool => {
      if ("schema" in tool && "type" in tool.schema && tool.schema.type === "object" &&
        "properties" in tool.schema && "name" in tool) {
        return { name: tool.name, description: tool.description, parameters: tool.schema };
      }
      return tool;
    }));
  }

  protected override completionWithRetry(request: ChatRequest) {
    return this._client!.chat(request);
  }

  override _convertMessageToPayload(messages: BaseMessage[]) {
    return super._convertMessageToPayload(messages).map((payload, i) => {
      // Сохраняем имя инструмента, JSON и идентификатор состояния из ответа API.
      const message = messages[i];
      if (payload.role === "function") return { ...payload, name: message.name, content: message.text };
      const state = message.additional_kwargs.function_state_id;
      return typeof state === "string" ? { ...payload, functions_state_id: state } : payload;
    });
  }
}

class Vectors extends GigaChatEmbeddings {
  protected override embeddingWithRetry(input: string | string[]) {
    return this._client.embeddings([input].flat(), this.model);
  }
}

export function models(env = loadEnv()) {
  const key = env.CLOUDRU_API_KEY?.trim();
  if (key) return cloudRu(key, env);

  const credentials = env.GIGACHAT_CREDENTIALS?.trim();
  if (!credentials) {
    return { name: "Демо", provider: "Демо", live: false, model: new DemoModel(), embeddings: localEmbeddings };
  }

  const name = env.GIGACHAT_MODEL || "GigaChat-2";
  const ca = env.GIGACHAT_CA_FILE && readFileSync(env.GIGACHAT_CA_FILE, "utf8");
  if (env.GIGACHAT_CA_FILE && !ca?.includes("BEGIN CERTIFICATE")) {
    throw new LessonError("Для GIGACHAT_CA_FILE нужен сертификат в формате PEM.");
  }
  const options = {
    credentials,
    baseUrl: env.GIGACHAT_BASE_URL || "https://api.giga.chat/v1",
    authUrl: env.GIGACHAT_AUTH_URL,
    scope: env.GIGACHAT_SCOPE || "GIGACHAT_API_PERS",
    timeout: 30,
    httpsAgent: ca ? new Agent({ ca: [...rootCertificates, ca] }) : undefined,
  };
  return {
    name, live: true, provider: "GigaChat API",
    model: new Chat({ ...options, model: name, temperature: 0.1, maxTokens: 512, disableStreaming: true }),
    embeddings: new Vectors({ ...options, model: env.GIGACHAT_EMBEDDINGS || "Embeddings" }),
  };
}
