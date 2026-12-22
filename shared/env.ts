import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Одинаково работает из корня проекта и из папки отдельного урока.
export function loadEnv() {
  const path = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
  return process.env;
}
