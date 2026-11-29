import { router } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { Sheet } from '@/components/Sheet';
import { act } from '@/projects/queries';
import { homeShort, stripLocation } from '@/sessions/file-refs';
import { useCapability } from '@/store/connection';

type OpenFile = (path: string, section?: string) => void;

const OpenFileContext = createContext<OpenFile | null>(null);
const KnownFileContext = createContext<((ref: string) => Promise<boolean>) | null>(null);

/** How the chat opens a file it mentions; null when the computer cannot find files for the phone (an older desktop). */
export function useOpenFile(): OpenFile | null {
  return useContext(OpenFileContext);
}

/** Lets the chat inside open the files it mentions, a relative path from the session's folder `cwd`. */
export function OpenFileProvider({ cwd, children }: { cwd?: string; children: ReactNode }) {
  const files = useFileOpener(cwd);
  const open = files.open;
  const value = useCallback<OpenFile>((path, section) => { open(path, section).catch(() => {}); }, [open]);
  const check = useCallback((ref: string) => isKnownFile(ref, cwd), [cwd]);
  return (
    <OpenFileContext.Provider value={files.can ? value : null}>
      <KnownFileContext.Provider value={files.can ? check : null}>
        {children}
        {files.sheet}
      </KnownFileContext.Provider>
    </OpenFileContext.Provider>
  );
}

// What the computer said about a path lately: kept a minute, so a chat
// scrolled back and forth asks once.
const KNOWN_MS = 60_000;
const KNOWN_MAX = 500;
const knownFiles = new Map<string, { at: number; found: Promise<boolean> }>();

/** Whether the computer finds the file or folder a session names (see locatePath). */
function isKnownFile(ref: string, cwd?: string): Promise<boolean> {
  const key = `${cwd || ''}\n${stripLocation(ref.trim())}`;
  const hit = knownFiles.get(key);
  if (hit && Date.now() - hit.at < KNOWN_MS) return hit.found;
  const found = locatePath(ref, cwd).then(() => true, () => false);
  knownFiles.delete(key);
  knownFiles.set(key, { at: Date.now(), found });
  if (knownFiles.size > KNOWN_MAX) knownFiles.delete(knownFiles.keys().next().value!);
  return found;
}

/**
 * Whether a path in a message's plain text names a file the computer has,
 * so it can be a link: false until it says so, and with an older desktop.
 */
export function useFileKnown(ref: string): boolean {
  const check = useContext(KnownFileContext);
  const [answer, setAnswer] = useState<{ ref: string; known: boolean } | null>(null);
  useEffect(() => {
    if (!check) return;
    let live = true;
    check(ref).then((known) => { if (live) setAnswer({ ref, known }); });
    return () => { live = false; };
  }, [check, ref]);
  return !!check && answer?.ref === ref && answer.known;
}

/** Where a file is on the computer: one of the folders the phone may read, and the path inside it. */
export type Place = { root: string; relativePath: string };
type Located = Place & { type: 'file' | 'directory'; choices?: Place[] };

/** The name a path ends with, for titles and messages. */
function nameOf(path: string): string {
  return path.split('/').filter(Boolean).pop() || path;
}

/**
 * Ask the computer where a path is. It may be only a file's name or the end
 * of its path (`ChatView.tsx`, `chat/ChatView.tsx`): the computer then looks
 * for it in the project's folders, and lists every file it found in `choices`
 * when there are several. Throws when it is not found or not in a folder the
 * phone may read.
 */
export async function locatePath(ref: string, cwd?: string): Promise<Located> {
  const path = stripLocation(ref.trim());
  return act<Located>('locate-file', cwd ? [path, cwd] : [path]);
}

/** Open what was found: a file in the file viewer (at `section` when a link names one), a folder in the file list. */
export function showPlace(found: Place & { type?: 'file' | 'directory' }, section?: string) {
  if (found.type === 'directory') router.push({ pathname: '/files', params: { root: found.root, path: found.relativePath, title: nameOf(found.relativePath) } });
  else router.push({ pathname: '/file', params: { root: found.root, path: found.relativePath, ...(section ? { section } : {}) } });
}

/**
 * Ask the computer where a path is, then open it (the first file, when the
 * name fits several). Says so when it is not found or not in a folder the
 * phone may read.
 */
export async function openPath(ref: string, cwd?: string, section?: string) {
  try {
    showPlace(await locatePath(ref, cwd), section);
  } catch (err: any) {
    Alert.alert(`Could not open ${nameOf(stripLocation(ref.trim()))}`, err?.message || String(err));
  }
}

/**
 * Opens the files a session mentions, relative paths from its folder `cwd`:
 * `open(ref, section, { quiet })` resolves true when it opened one. When a
 * name fits several files, `sheet` (to be drawn by the caller) asks which.
 * Quiet: nothing is said when it is not found (a tap in the terminal on
 * something that only looked like a path). `can` is false with an older
 * desktop, which cannot find files for the phone.
 */
export function useFileOpener(cwd?: string) {
  const can = useCapability('locate-file');
  const [pick, setPick] = useState<{ name: string; section?: string; choices: Place[] } | null>(null);
  const open = useCallback(async (ref: string, section?: string, { quiet = false }: { quiet?: boolean } = {}) => {
    const name = nameOf(stripLocation(ref.trim()));
    let found: Located;
    try {
      found = await locatePath(ref, cwd);
    } catch (err: any) {
      if (!quiet) Alert.alert(`Could not open ${name}`, err?.message || String(err));
      return false;
    }
    if (found.type !== 'directory' && found.choices && found.choices.length > 1) setPick({ name, section, choices: found.choices });
    else showPlace(found, section);
    return true;
  }, [cwd]);
  const sheet = useMemo(() => (
    <Sheet
      visible={pick !== null}
      title={pick ? `${pick.choices.length} files are called ${pick.name}` : undefined}
      onClose={() => setPick(null)}
      options={pick?.choices.map((choice) => ({
        label: choice.relativePath,
        hint: homeShort(choice.root),
        onPress: () => showPlace(choice, pick.section),
      }))}
    />
  ), [pick]);
  return { can, open, sheet };
}
