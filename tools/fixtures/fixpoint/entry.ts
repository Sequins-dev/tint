import { runGraphCheck } from "./graph.ts";
import { runRecordsCheck } from "./records.ts";
import { runTextCheck } from "./text.ts";

export function run(): number {
  const records = runRecordsCheck();
  const graph = runGraphCheck();
  const text = runTextCheck();
  if (graph < 0 || text === 0) return 1;
  console.log(
    "fixpoint-ok " + String(records) + ":" + String(graph) + ":" + String(text),
  );
  return 42;
}
