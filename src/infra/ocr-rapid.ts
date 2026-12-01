import type { ReadingScript } from '../domain/ocr-language.ts';
import { scriptOf } from '../domain/ocr-language.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { Ocr, OcrError, OcrMissing, OcrReading } from '../use-cases/ports/ocr.ts';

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

const SCRIPT_PATH = `${import.meta.dir}/rapidocr-run.py`;

// A run that named no language settles it by reading the image rather than guessing from its path.
// The probe is `ch` at PP-OCRv5 because it is the widest dictionary RapidOCR ships, holding
// ideographs, both kana syllabaries and accented Latin at once, so one reading can say which script
// the image is in. Its own reading is then thrown away, since the model that recognises everything
// is the best at nothing: measured against real files, PP-OCRv5 drops characters from this tenant's
// Chinese that PP-OCRv4 reads whole. So the probe only classifies, and the answer comes from the
// model built for what it found. `latin` at PP-OCRv5 keeps the word spacing every `ch` model runs
// together and holds the accented characters Dutch and French need, which `en` cannot emit at all.
const AUTO = 'auto';
const PROBE: Model = { lang: 'ch', version: 'PP-OCRv5' };
const FOR_SCRIPT: Record<ReadingScript, Model> = {
  japanese: { lang: 'japan', version: 'PP-OCRv4' },
  chinese: { lang: 'ch', version: 'PP-OCRv4' },
  latin: { lang: 'latin', version: 'PP-OCRv5' },
};
const NAMED_VERSION = 'PP-OCRv4';

// A run that names the Latin model gets the one `auto` picks for a Latin image, for the same reason.
const namedModel = (lang: string): Model => (lang === FOR_SCRIPT.latin.lang ? FOR_SCRIPT.latin : { lang, version: NAMED_VERSION });

// Python goes by either name: `python3` everywhere but Windows, where an install often puts only
// `python` on the path.
const PYTHONS = ['python3', 'python'];
const IMPORT_CHECK = 'import rapidocr, onnxruntime';

type Found = 'ready' | 'no-packages' | 'absent';

// A Python that starts and cannot import says which module it lacks. Anything else, a command that
// is not there or the stub Windows ships in place of Python, is no Python.
const probe = async (shell: Shell, python: string): Promise<Found> => {
  try {
    const run = await shell([python, '-c', IMPORT_CHECK]);
    if (run.exitCode === 0) return 'ready';
    return /ModuleNotFoundError|ImportError/.test(run.stderr) ? 'no-packages' : 'absent';
  } catch {
    return 'absent';
  }
};

type Looked = { readonly python?: string; readonly lacking?: string };

// The first Python that can do OCR, or failing that the first one that starts, which is the one to
// install the packages into.
const lookFor = async (shell: Shell, candidates: ReadonlyArray<string>): Promise<Looked> => {
  let lacking: string | undefined;
  for (const candidate of candidates) {
    const found = await probe(shell, candidate);
    if (found === 'ready') return { python: candidate };
    if (found === 'no-packages') lacking ??= candidate;
  }
  return lacking === undefined ? {} : { lacking };
};

const missingOf = (looked: Looked): OcrMissing => (looked.lacking === undefined ? { kind: 'no-python' } : { kind: 'no-packages', python: looked.lacking });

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

// An image the probe found no text in is not read again: there is no script to get right, and a
// mailbox is full of signature pictures that would otherwise pay for a second pass saying nothing.
// A probe that failed is reported rather than retried, since the second read would fail alike.
const reading = async (options: RapidOptions, path: string): Promise<Result<OcrReading, OcrError>> => {
  if (options.lang !== AUTO) return readWith(options, path, namedModel(options.lang));
  const probe = await readWith(options, path, PROBE);
  if (!probe.ok || probe.value.text.trim().length === 0) return probe;
  return readWith(options, path, FOR_SCRIPT[scriptOf(probe.value.text)]);
};

export const createRapidOcr = (options: RapidOptions): Ocr => {
  // The Python the check found, which every read after it starts.
  let python = options.binary;
  return {
    ready: async (): Promise<Result<void, OcrMissing>> => {
      const looked = await lookFor(options.shell, options.binary === undefined ? PYTHONS : [options.binary]);
      if (looked.python === undefined) return err(missingOf(looked));
      python = looked.python;
      return ok(undefined);
    },
    read: async (path): Promise<Result<OcrReading, OcrError>> => {
      try {
        return await reading({ ...options, binary: python }, path);
      } catch (error) {
        return err({ kind: 'unavailable', message: formatError(error) });
      }
    },
  };
};

export const createBunShell = (): Shell => async (command) => {
  const [binary, ...args] = command;
  const spawned = Bun.spawn([binary ?? '', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text()]);
  return { exitCode: await spawned.exited, stdout, stderr };
};
