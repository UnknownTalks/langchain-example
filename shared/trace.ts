import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { Serialized } from "@langchain/core/load/serializable";
import type { LLMResult } from "@langchain/core/outputs";
import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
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
export class Trace extends BaseCallbackHandler {
  name = "workshop";
  steps: Step[] = [];
  sources: Hit[] = [];
  private start = performance.now();
  private active = new Map<string, { step: Step; start: number }>();

  private modelName: string;
  private progress?: (steps: Step[]) => void;

  constructor(modelName: string, progress?: (steps: Step[]) => void) {
    super({ _awaitHandler: true });
    this.modelName = modelName;
    this.progress = progress;
  }

  private begin(id: string, kind: Step["kind"], name: string, input: string, tags?: string[]) {
    const lane = tags?.find(tag => ["Размещение", "Погода", "Координатор"].includes(tag));
    const step: Step = { kind, name, input, lane, pending: true, output: "", ms: 0 };
    this.steps.push(step);
    this.active.set(id, { step, start: performance.now() });
    this.progress?.(this.steps);
  }

  private end(id: string, output: string, tokens?: number, failed = false) {
    const entry = this.active.get(id);
    if (!entry) return;
    Object.assign(entry.step, { ms: elapsed(entry.start), output, tokens, failed, pending: false });
    this.active.delete(id);
    this.progress?.(this.steps);
  }

  record(name: string, input: string, output: string, start?: number) {
    this.steps.push({ kind: "policy", name, input, output, ms: start ? elapsed(start) : 0 });
    this.progress?.(this.steps);
  }

  handleChatModelStart(_: Serialized, [messages]: BaseMessage[][], id: string, _parent?: string, _extra?: unknown, tags?: string[]) {
    const history = messages.map(message => {
      if (message instanceof AIMessage && message.tool_calls?.length) {
        return "ai → " + message.tool_calls.map(call => call.name + "(" + JSON.stringify(call.args) + ")").join(", ");
      }
      const role = message instanceof ToolMessage ? message.name : message.type;
      return `${role}: ${message.text}`;
    });
    this.begin(id, "model", this.modelName, history.join("\n"), tags);
  }

  handleLLMEnd(result: LLMResult, id: string) {
    const generation = result.generations[0][0];
    const message = "message" in generation ? generation.message : undefined;
    if (message instanceof AIMessage) {
      const calls = message.tool_calls?.map(c => ({ name: c.name, args: c.args }));
      this.end(id, calls?.length ? JSON.stringify(calls) : message.text, message.usage_metadata?.total_tokens);
    } else this.end(id, generation.text);
  }

  handleToolStart(_: Serialized, input: string, id: string, _parent?: string,
    _tags?: string[], _metadata?: unknown, name?: string) {
    this.begin(id, "tool", name ?? "tool", input, _tags);
  }

  handleToolEnd(output: unknown, id: string) {
    this.end(id, output instanceof ToolMessage ? output.text : String(output));
  }

  handleToolError(_: unknown, id: string) { this.end(id, "Ошибка инструмента", undefined, true); }
  handleLLMError(_: unknown, id: string) { this.end(id, "Ошибка модели", undefined, true); }

  trackSearch(search: Search): Search {
    return async query => {
      const id = crypto.randomUUID();
      this.begin(id, "retrieval", "pgvector", query);
      try {
        const hits = await search(query);
        this.sources.push(...hits);
        this.end(id, hits.map(doc => `[${doc.id}] ${doc.score.toFixed(3)} · ${doc.title}`).join("\n"));
        return hits;
      } catch (error) {
        this.end(id, "Ошибка поиска", undefined, true);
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
