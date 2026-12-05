// Watch state: last seen prices, persisted between runs so the agent can
// tell what actually moved. Stored in reports/state.json (gitignored).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export interface WatchState {
  [mint: string]: { price: number; at: string };
}

export function loadState(root: string): WatchState {
  const path = join(root, "reports", "state.json");
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as WatchState;
  } catch {
    return {};
  }
}

export function saveState(root: string, state: WatchState): void {
  const dir = join(root, "reports");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state, null, 2));
}

export function appendAlert(root: string, line: string): void {
  const dir = join(root, "reports");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "alerts.log");
  const prev = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeFileSync(path, prev + line + "\n");
}
