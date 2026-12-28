import { existsSync } from "fs";
import path from "path";
import { Worker } from "worker_threads";

/**
 * Plain text of an untrusted PDF, with hard bounds.
 *
 * Parsing is CPU bound, so a timer on the main thread cannot interrupt it (and a hostile file would
 * stall every other request). Each parse therefore runs in its own worker thread with a memory cap and
 * is terminated when the time runs out. Waiting for a free worker counts towards the same deadline.
 */

export const PDF_TIMEOUT_MS = 15_000;
export const PDF_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_MAX_PAGES = 300;
export const PDF_MAX_CHARS = 2_000_000;
const PDF_MAX_WORKERS = 3;
const PDF_MAX_QUEUE = 20;
const PDF_WORKER_MEMORY_MB = 256;
/** Limits for the in-process path, used only when the host cannot start a worker. */
const INLINE_MAX_BYTES = 2 * 1024 * 1024;
const INLINE_MAX_PAGES = 20;

export type PdfTextErrorCode = "timeout" | "too_large" | "busy" | "parse_failed";

export class PdfTextError extends Error {
  constructor(public readonly code: PdfTextErrorCode, message: string) {
    super(message);
    this.name = "PdfTextError";
  }
}

export interface PdfTextOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxPages?: number;
  maxChars?: number;
  /** Tests only: replaces the worker's program. */
  workerSource?: string;
}

interface WorkerMessage {
  ok: boolean;
  text?: string;
  error?: string;
  /** The parser could not be loaded inside the worker (packaging, not the file). */
  load?: boolean;
}

// The parser reads a Uint8Array reliably; a Node Buffer (whose slice() shares memory) makes it misread offsets.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("worker_threads");
let parse;
try { parse = require(workerData.modulePath); } catch (e) { parentPort.postMessage({ ok: false, load: true, error: String(e && e.message) }); }
if (parse) {
  Promise.resolve()
    .then(() => parse(workerData.bytes, { max: workerData.maxPages }))
    .then((r) => parentPort.postMessage({ ok: true, text: String((r && r.text) || "").slice(0, workerData.maxChars) }))
    .catch((e) => parentPort.postMessage({ ok: false, error: String((e && e.message) || e).slice(0, 300) }));
}
`;

/** The parser's library file (its package entry runs a self-test when loaded outside a parent module). */
function parserPath(): string | null {
  const p = path.join(process.cwd(), "node_modules", "pdf-parse", "lib", "pdf-parse.js");
  return existsSync(p) ? p : null;
}

/* ---------- worker slots ---------- */

let running = 0;
const waiting: Array<() => void> = [];

function acquire(deadline: number): Promise<void> {
  if (running < PDF_MAX_WORKERS) {
    running++;
    return Promise.resolve();
  }
  if (waiting.length >= PDF_MAX_QUEUE) return Promise.reject(new PdfTextError("busy", "Too many PDFs are being read right now. Try again."));
  return new Promise((resolve, reject) => {
    const go = () => {
      clearTimeout(timer);
      running++;
      resolve();
    };
    const timer = setTimeout(() => {
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
      reject(new PdfTextError("timeout", "Reading the PDF took too long."));
    }, Math.max(deadline - Date.now(), 0));
    waiting.push(go);
  });
}

function release(): void {
  running--;
  waiting.shift()?.();
}

function runWorker(source: string, data: Record<string, unknown>, deadline: number): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(source, { eval: true, workerData: data, env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: PDF_WORKER_MEMORY_MB, maxYoungGenerationSizeMb: 32 } });
    } catch (err) {
      resolve({ ok: false, load: true, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Stops CPU work mid-page; resolves once the thread is gone.
      void worker.terminate().then(fn, fn);
    };
    const timer = setTimeout(() => finish(() => reject(new PdfTextError("timeout", "Reading the PDF took too long."))), Math.max(deadline - Date.now(), 0));
    worker.once("message", (m: WorkerMessage) => finish(() => resolve(m)));
    worker.once("error", (err) => finish(() => reject(new PdfTextError("parse_failed", err instanceof Error ? err.message : String(err)))));
    worker.once("exit", () => finish(() => reject(new PdfTextError("parse_failed", "The PDF reader stopped unexpectedly."))));
  });
}

/** Small files only: page parsing yields between pages, so the timer can fire there, but not inside a page. */
async function parseInline(bytes: Buffer, maxPages: number, maxChars: number, deadline: number): Promise<string> {
  if (bytes.length > INLINE_MAX_BYTES) throw new PdfTextError("too_large", "This PDF is too large to read here.");
  const pdfParse = (await import("pdf-parse")).default;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const parsed = await Promise.race([
      pdfParse(new Uint8Array(bytes) as Buffer, { max: Math.min(maxPages, INLINE_MAX_PAGES) }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PdfTextError("timeout", "Reading the PDF took too long.")), Math.max(deadline - Date.now(), 0));
      }),
    ]);
    return String(parsed.text ?? "").slice(0, maxChars);
  } catch (err) {
    if (err instanceof PdfTextError) throw err;
    throw new PdfTextError("parse_failed", err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}

/** Text layer of a PDF. Throws `PdfTextError` (`timeout`, `too_large`, `busy`, `parse_failed`). */
export async function pdfText(bytes: Buffer, opts: PdfTextOptions = {}): Promise<string> {
  const maxBytes = Math.min(opts.maxBytes ?? PDF_MAX_BYTES, PDF_MAX_BYTES);
  const maxPages = Math.min(Math.max(opts.maxPages ?? PDF_MAX_PAGES, 1), PDF_MAX_PAGES);
  const maxChars = Math.min(opts.maxChars ?? PDF_MAX_CHARS, PDF_MAX_CHARS);
  if (bytes.length > maxBytes) throw new PdfTextError("too_large", "This PDF is too large to read.");
  const deadline = Date.now() + Math.min(Math.max(opts.timeoutMs ?? PDF_TIMEOUT_MS, 1), 60_000);
  const modulePath = parserPath();
  await acquire(deadline);
  try {
    if (modulePath) {
      const m = await runWorker(opts.workerSource ?? WORKER_SOURCE, { modulePath, bytes: new Uint8Array(bytes), maxPages, maxChars }, deadline);
      if (m.ok) return m.text ?? "";
      if (!m.load) throw new PdfTextError("parse_failed", m.error ?? "The PDF could not be read.");
    }
    return await parseInline(bytes, maxPages, maxChars, deadline);
  } finally {
    release();
  }
}
