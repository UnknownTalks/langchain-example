import type { Model, Tool } from "./sdk.ts";
import type { Hit, Search } from "./lesson.ts";

export type Step = {
  kind: "model" | "tool" | "retrieval" | "policy";
  lane?: string;
  pending?: boolean;
  name: string;
  input: string;
  output: string;
  ms: number;
  tokens?: number;
  failed?: boolean;
};

export type Run = {
  question: string;
  answer: string;
  error?: string;
  approval?: string;
  variables?: { topic: string; count: number };
  memory?: { role: string; text: string }[];
  context?: { limit: number; used: number; total: number; parts: { text: string; included: boolean }[] };
  skills?: { name: string; description: string }[];
  mcp?: { name: string; description: string; allowed: boolean }[];
  steps: Step[];
  sources: Hit[];
  metrics: { ms: number; models: number; tools: number; tokens: number | null };
};

function elapsed(start: number) {
  return Math.round((performance.now() - start) * 100) / 100;
}

// Один экземпляр на запрос. Запоминаем только публичные входы и выходы.
export class Trace {
  steps: Step[] = [];
  sources: Hit[] = [];
  private start = performance.now();
  private modelName: string;
  private progress?: (steps: Step[]) => void;

  constructor(modelName: string, progress?: (steps: Step[]) => void) {
    this.modelName = modelName;
    this.progress = progress;
  }

  record(name: string, input: string, output: string, start?: number) {
    this.steps.push({ kind: "policy", name, input, output, ms: start ? elapsed(start) : 0 });
    this.progress?.(this.steps);
  }

  private begin(kind: Step["kind"], name: string, input: string, lane?: string) {
    const start = performance.now();
    const step: Step = { kind, name, input, lane, pending: true, output: "", ms: 0 };
    this.steps.push(step);
    this.progress?.(this.steps);
    return (output: string, tokens?: number, failed = false) => {
      Object.assign(step, { output, tokens, failed, ms: elapsed(start), pending: false });
      this.progress?.(this.steps);
    };
  }

  model(client: Model, lane?: string): Model {
    return { chat: async request => {
      const input = request.messages.map(m => {
        if (m.function_call) return "assistant → " + JSON.stringify(m.function_call);
        return (m.name ?? m.role) + ": " + m.content;
      });
      const end = this.begin("model", this.modelName, input.join("\n"), lane);
      try {
        const response = await client.chat(request);
        const message = response.choices[0].message;
        end(message.function_call ? JSON.stringify(message.function_call) : message.content ?? "",
          response.usage?.total_tokens);
        return response;
      } catch (error) {
        end("Ошибка модели", undefined, true);
        throw error;
      }
    }};
  }

  tool(action: Tool, lane?: string): Tool {
    return { ...action, run: async args => {
      const end = this.begin("tool", action.name, JSON.stringify(args), lane);
      try {
        const output = await action.run(args);
        end(output);
        return output;
      } catch (error) {
        end("Ошибка инструмента", undefined, true);
        throw error;
      }
    }};
  }

  trackSearch(search: Search): Search {
    return async query => {
      const end = this.begin("retrieval", "pgvector", query);
      try {
        const hits = await search(query);
        this.sources.push(...hits);
        end(hits.map(doc => `[${doc.id}] ${doc.score.toFixed(3)} · ${doc.title}`).join("\n"));
        return hits;
      } catch (error) {
        end("Ошибка поиска", undefined, true);
        throw error;
      }
    };
  }

  finish(question: string, answer: string, error?: string): Run {
    const models = this.steps.filter(s => s.kind === "model");
    const tokens = models.length && models.every(s => s.tokens !== undefined)
      ? models.reduce((sum, s) => sum + s.tokens!, 0) : null;
    return {
      question, answer, error, steps: this.steps, sources: this.sources,
      metrics: { ms: elapsed(this.start), models: models.length, tokens,
        tools: this.steps.filter(s => s.kind === "tool").length },
    };
  }
}
