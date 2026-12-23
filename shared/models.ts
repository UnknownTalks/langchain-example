import type { Embeddings } from "gigachat/interfaces";
import { loadEnv } from "./env.ts";
import { localEmbeddings } from "../examples/06-rag/index.ts";
import { createSDK, send } from "./sdk.ts";
import { DemoModel } from "./demo.ts";

export function models(env = loadEnv()) {
  if (!env.CLOUDRU_API_KEY?.trim() && !env.GIGACHAT_CREDENTIALS?.trim()) {
    return { name: "Демо", provider: "Демо", live: false, model: new DemoModel(), embeddings: localEmbeddings };
  }
  const { name, cloud, model, sdk } = createSDK(env);
  const vectors = cloud ? env.CLOUDRU_EMBEDDINGS || "local" : env.GIGACHAT_EMBEDDINGS || "Embeddings";
  async function embed(texts: string[]) {
    const { data }: Embeddings = await send(() => sdk.embeddings(texts, vectors), cloud);
    return data.sort((a, b) => a.index - b.index).map(row => row.embedding);
  }
  return {
    name, model, live: true, provider: cloud ? "Cloud.ru" : "GigaChat API",
    embeddings: vectors === "local" ? localEmbeddings :
      { model: vectors, embedDocuments: embed, embedQuery: async (text: string) => (await embed([text]))[0] },
  };
}
