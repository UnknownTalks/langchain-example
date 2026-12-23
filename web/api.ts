import type { Run, Step } from "../shared/trace.ts";
import type { Report } from "../examples/16-evals/index.ts";

const session = sessionStorage.getItem("lab") ?? crypto.randomUUID();
sessionStorage.setItem("lab", session);

async function post(path: string, data: object, stream = false) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: stream ? "application/x-ndjson" : "application/json",
    },
    body: JSON.stringify({ ...data, session }),
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return response;
}

export const reset = (lesson: number) => post("reset", { lesson });
export async function decide(id: string, approved: boolean): Promise<Run> {
  return (await post("decision", { id, approved })).json();
}

type Event = { steps?: Step[]; report?: Report; result?: Run | Report };

export async function execute(options: object, receive: (event: Event) => void) {
  const response = await post("run", options, true);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw new Error("Сервер прервал выполнение.");
    const lines = (buffer + value).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const event: Event = JSON.parse(line);
      receive(event);
      if (event.result) return;
    }
  }
}
