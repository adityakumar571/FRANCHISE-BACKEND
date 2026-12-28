/**
 * Reads a medicine Excel/CSV in a separate thread, so a big file never blocks the API.
 * Sends { total } once, then the rows in batches; waits for "next" before each batch.
 */
import fs from "fs";
import { parentPort, workerData } from "worker_threads";
import xlsx from "xlsx";
import { toSuperadminRow } from "./excelParser.js";

const BATCH = 1000;
const buffer = Buffer.concat(workerData.parts.map((p) => fs.readFileSync(p)));
const workbook = xlsx.read(buffer, { type: "buffer", dense: true, cellFormula: false, cellHTML: false, cellText: false });
const rows = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);

let pos = 0;
parentPort.on("message", () => {
  const batch = rows.slice(pos, pos + BATCH).map(toSuperadminRow);
  parentPort.postMessage({ start: pos, rows: batch });
  pos += BATCH;
  if (!batch.length) parentPort.close();
});
parentPort.postMessage({ total: rows.length });
