import { LessonError } from "../shared/lesson.ts";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename } from "node:path";
import { build } from "esbuild";
import { lessonNotes } from "./notes.ts";
import { z } from "zod";
import { lessons } from "../shared/catalog.ts";
import { workshop } from "../shared/workshop.ts";
import { documents } from "../examples/06-rag/index.ts";
import { cases } from "../examples/16-evals/index.ts";

// Собираем только браузерный код. Ключи и SDK остаются в процессе Node.
const app = workshop();
const port = Number(process.env.PORT || 3000);
const buildResult = await build({
  entryPoints: ["web/client.tsx"], bundle: true, minify: true,
  write: false, outdir: "dist", loader: { ".woff2": "file" },
});
const assets = new Map(buildResult.outputFiles.map(file => ["/" + basename(file.path), file.contents]));
const html = await readFile("web/index.html");
const source = await Promise.all(lessons.map(async ({ folder }) => {
  const read = (file: string) => readFile(`examples/${folder}/${file}`, "utf8");
  return {
    code: await read("index.ts"),
    ...lessonNotes(await read("README.md")),
  };
}));

const request = z.object({
  lesson: z.number().int().min(1).max(lessons.length),
  question: z.string().trim().min(1).max(500).optional(),
  maxTurns: z.number().int().min(2).max(4).optional(),
  session: z.uuid().optional(),
  budget: z.number().int().min(0).max(500).optional(),
  count: z.number().int().min(2).max(4).optional(),
});

const server = createServer(async (req, res) => {
  const path = req.url ?? "/";
  const json = (data: unknown, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };

  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Cache-Control", "no-store");
  if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(req.headers.host ?? "")) {
    return json({ error: "Недопустимый адрес" }, 403);
  }
  if (req.method === "GET" && path === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(html);
  }
  if (path === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }
  if (req.method === "GET" && assets.has(path)) {
    const mime = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "font/woff2";
    res.writeHead(200, { "Content-Type": mime });
    return res.end(assets.get(path));
  }
  if (req.method === "GET" && path === "/api/course") return json({ ...app.info, documents, cases, source });
  if (req.method !== "POST" || !["/api/run", "/api/decision", "/api/reset"].includes(path)) return json({ error: "Страница не найдена" }, 404);
  if (req.headers["content-type"] !== "application/json" ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
    return json({ error: "Недопустимый источник запроса" }, 403);
  }

  try {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) return json({ error: "Слишком длинный запрос" }, 413);
    }
    const payload = JSON.parse(body);
    if (path === "/api/reset") {
      app.reset(z.uuid().parse(payload.session), z.union([z.literal(7), z.literal(15)]).optional().parse(payload.lesson));
      return json({ ok: true });
    }
    if (path === "/api/decision") {
      const { session, id, approved } = z.object({
        session: z.uuid(), id: z.uuid(), approved: z.boolean(),
      }).strict().parse(payload);
      return json(await app.resolve(session, id, approved));
    }

    const { lesson, question, maxTurns, session, budget, count } = request.parse(payload);
    const evals = lesson === lessons.length;
    if (!evals && !question) return json({ error: "Введите вопрос" }, 400);
    if ([7, 12, 15].includes(lesson) && !session) return json({ error: "Нужна сессия" }, 400);

    const stream = req.headers.accept === "application/x-ndjson";
    if (stream) res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    function update(message: unknown) {
      if (stream && !res.destroyed) res.write(JSON.stringify(message) + "\n");
    }
    const result = evals
      ? await app.evaluate(maxTurns, report => update({ report }))
      : await app.run(lesson, question!, { session, maxTurns, budget, count, progress: steps => update({ steps }) });
    if (!stream) return json(result);
    update({ result });
    res.end();
  } catch (error) {
    if (res.headersSent) return res.end();
    return json({ error: error instanceof LessonError ? error.message : "Не удалось выполнить запрос" }, 400);
  }
});

server.on("error", () => {
  console.error(`Проверьте порт ${port}. Для смены укажите PORT в .env.`);
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
  console.log(`GigaChain Lab · ${app.info.name} · ${app.info.db} + pgvector\nhttp://127.0.0.1:${port}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => void app.close()));
}
