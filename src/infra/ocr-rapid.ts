import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { Ocr, OcrError, OcrReading } from '../use-cases/ports/ocr.ts';

// RapidOCR's own CLI prints a free-text dataclass repr and its `--lang_type` flag only feeds
// visualisation, never the recognizer (confirmed by reading its source), so this drives the Python
// API directly through a bundled script instead: clean JSON out, and the language actually applies.
export type ShellRun = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

export type Shell = (command: ReadonlyArray<string>) => Promise<ShellRun>;

export type RapidOptions = {
  readonly shell: Shell;
  readonly lang: string;
  readonly binary?: string;
};

type Model = { readonly lang: string; readonly version: string };

const VERSION = 'PP-OCRv4';

const SCRIPT_PATH = `${import.meta.dir}/rapidocr-run.py`;

const lastLine = (text: string): string => text.trim().split('\n').slice(-1)[0] ?? '';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// Each entry is `{box, txt, score}`; only the recognised text lines are what the image actually said.
const textsFrom = (stdout: string): string => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) return '';
  return parsed
    .filter(isRecord)
    .map((entry) => entry['txt'])
    .filter((txt): txt is string => typeof txt === 'string')
    .join('\n');
};

const readWith = async (options: RapidOptions, path: string, model: Model): Promise<Result<OcrReading, OcrError>> => {
  const run = await options.shell([options.binary ?? 'python3', SCRIPT_PATH, path, model.lang, model.version]);
  if (run.exitCode !== 0) return err({ kind: 'failed', message: lastLine(run.stderr) || `rapidocr exited ${run.exitCode}` });
  return ok({ text: textsFrom(run.stdout), label: `rapidocr (${model.lang})` });
};

export const createRapidOcr = (options: RapidOptions): Ocr => ({
  read: async (path): Promise<Result<OcrReading, OcrError>> => {
    try {
      return await readWith(options, path, { lang: options.lang, version: VERSION });
    } catch (error) {
      return err({ kind: 'unavailable', message: formatError(error) });
    }
  },
});

export const createBunShell = (): Shell => async (command) => {
  const [binary, ...args] = command;
  const spawned = Bun.spawn([binary ?? '', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text()]);
  return { exitCode: await spawned.exited, stdout, stderr };
};
