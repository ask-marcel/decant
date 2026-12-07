// The two folders whose drafts do not keep a thread live: the trash and the junk. A listing of Graph
// v1.0 does not say which folder is which, and the names that Outlook shows change with the language
// of the mailbox. Graph takes these well-known names in place of the id of a folder, in each language,
// so the mailbox sync asks for the id of each one time and keeps it.
export const WELL_KNOWN_FOLDERS = { deletedItems: 'deleteditems', junkEmail: 'junkemail' } as const;

export type WellKnownKey = keyof typeof WELL_KNOWN_FOLDERS;

export type WellKnownName = (typeof WELL_KNOWN_FOLDERS)[WellKnownKey];

export type WellKnownFolders = { readonly [key in WellKnownKey]?: string };

const KEYS: ReadonlyArray<WellKnownKey> = ['deletedItems', 'junkEmail'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// Only the ids that are text. Absent from a state from before the ids were kept.
export const wellKnownOf = (raw: unknown): { readonly wellKnown?: WellKnownFolders } => {
  if (!isRecord(raw)) return {};
  return { wellKnown: Object.fromEntries(KEYS.flatMap((key) => (typeof raw[key] === 'string' ? [[key, raw[key]] as const] : []))) };
};

// The folders whose id the state does not hold yet.
export const unknownFolders = (known: WellKnownFolders | undefined): ReadonlyArray<WellKnownKey> => KEYS.filter((key) => known?.[key] === undefined);

export const withWellKnown = <S extends { readonly wellKnown?: WellKnownFolders }>(state: S, key: WellKnownKey, id: string): S => ({
  ...state,
  wellKnown: { ...state.wellKnown, [key]: id },
});

// The ids of the folders that the state holds, for a check of the folder of a message.
export const knownIds = (known: WellKnownFolders | undefined): ReadonlySet<string> => new Set(KEYS.flatMap((key) => known?.[key] ?? []));
