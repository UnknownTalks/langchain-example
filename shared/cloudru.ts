import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { ChatOpenAI, OpenAIEmbeddings } from "@langchain/openai";
import { localEmbeddings } from "../examples/06-rag/index.ts";

// Cloud.ru Foundation Models принимает запросы в формате OpenAI.
export function cloudRu(apiKey: string, env: NodeJS.ProcessEnv) {
  const name = env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41";
  const options = {
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    maxConcurrency: 1,
    maxRetries: 4,
    timeout: 90_000,
    // Preview иногда возвращает 429 без Retry-After. Повторяем с увеличением паузы.
    onFailedAttempt(error: Error) {
      const rate = classifyRateLimitError(error);
      if (!rate || rate.action === "stop" || rate.reason === "retry_after_too_large") throw error;
      if (rate.retryAfterMs) Object.assign(error, { retryAfterMs: rate.retryAfterMs });
    },
  };

  // ChatOpenAI здесь задаёт протокол. Адрес Cloud.ru и имя GigaChat выбирают модель.
  const model = new ChatOpenAI({
    ...options,
    model: name,
    useResponsesApi: false,
    maxTokens: 2500,
    temperature: 0.5,
    presencePenalty: 0,
    topP: 0.95,
  });

  const embeddingName = env.CLOUDRU_EMBEDDINGS || "local";
  const embeddings = embeddingName === "local" ? localEmbeddings :
    new OpenAIEmbeddings({ ...options, model: embeddingName, encodingFormat: "float" });

  return { name, live: true, provider: "Cloud.ru", model, embeddings };
}
