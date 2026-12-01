import { extensionOf } from '../domain/conversion-plan.ts';
import { cutDataPictures } from '../domain/data-pictures.ts';
import { safeSegment } from '../domain/kb-path.ts';
import { linkDestination } from '../domain/markdown-link.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { EmbeddedImage } from './ports/drive-reader.ts';
import type { Files, FilesError } from './ports/files.ts';

// The folder a document's own pictures sit in, named after the document so the two stay together
// and sort side by side.
const MEDIA_SUFFIX = '.media';

const MIN_DIGITS = 2;

// Each picture is numbered in the order the source gave it, wide enough to sort as a number, with the
// extension its part had. The part's own name says no more than the number does, and it can be a
// 40-character hash: copied into the name, one made a path longer than Windows accepts.
const mediaNames = (images: ReadonlyArray<EmbeddedImage>): ReadonlyArray<string> => {
  const width = Math.max(MIN_DIGITS, String(images.length).length);
  return images.map((image, at) => {
    const extension = extensionOf(image.path.split('/').at(-1) ?? '');
    const suffix = extension === undefined ? '' : `.${extension}`;
    return safeSegment(`image-${String(at + 1).padStart(width, '0')}${suffix}`);
  });
};

export type PlaceImagesDeps = { readonly files: Files };

export type PlacedImages = { readonly paths: ReadonlyArray<string>; readonly section: string };

// Each picture is written to the disk and linked with no text under it: the picture is there to
// open, and the markdown does not pretend to know what it shows.
// Shared by a workbook in a library, a document attached to a mail and the pages of a scanned PDF, which
// all get the pictures apart from the text: the same folder, the same names, the same section. A Word
// document in a library gets them in its text instead, and `placeDataPictures` below puts them in the
// same folder.
// A document can hold a hundred pictures, so the caller is told which one is being saved. A caller
// with nowhere to say it passes nothing.
export type SayWhat = (what: string) => void;

const entryFor = (name: string, pictureName: string): string => {
  const target = linkDestination(`./${name}${MEDIA_SUFFIX}/${pictureName}`);
  return `![${pictureName}](${target})`;
};

export const placeImages = async (
  deps: PlaceImagesDeps,
  directory: string,
  name: string,
  images: ReadonlyArray<EmbeddedImage>,
  saying: SayWhat = () => undefined
): Promise<Result<PlacedImages, FilesError>> => {
  const folder = `${directory}/${name}${MEDIA_SUFFIX}`;
  const names = mediaNames(images);
  const paths: string[] = [];
  const entries: string[] = [];
  for (const [at, image] of images.entries()) {
    saying(`saving picture ${at + 1}/${images.length}`);
    const pictureName = names[at] ?? '';
    const written = await deps.files.writeBytes(`${folder}/${pictureName}`, image.bytes);
    if (!written.ok) return written;
    paths.push(`${folder}/${pictureName}`);
    entries.push(entryFor(name, pictureName));
  }
  return ok({ paths, section: `\n\n## Images\n\n${entries.join('\n\n')}\n` });
};

export type PlacedPictures = { readonly body: string; readonly paths: ReadonlyArray<string> };

// A Word document's pictures, which the library gives in their place in its text, go to the same
// folder as the pictures taken out apart, and the text links to each one where it stood.
export const placeDataPictures = async (deps: PlaceImagesDeps, directory: string, name: string, markdown: string, saying: SayWhat): Promise<Result<PlacedPictures, FilesError>> => {
  const cut = cutDataPictures(markdown, `./${name}${MEDIA_SUFFIX}`);
  const folder = `${directory}/${name}${MEDIA_SUFFIX}`;
  const paths: string[] = [];
  for (const [at, picture] of cut.pictures.entries()) {
    saying(`saving picture ${at + 1}/${cut.pictures.length}`);
    const path = `${folder}/${picture.name}`;
    const written = await deps.files.writeBytes(path, picture.bytes);
    if (!written.ok) return written;
    paths.push(path);
  }
  return ok({ body: cut.text, paths });
};
