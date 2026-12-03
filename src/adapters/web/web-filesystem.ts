import {
  EditorFileFingerprintAlgorithms,
  EditorFileLoadKinds,
  missingEditorFile,
  type EditorFileLoadResult,
  type EditorFilePort,
} from '../../ports/editor-file.js';
import {
  FilePreviewKinds,
  FILE_PREVIEW_MAX_LINES,
  type FilePreviewResult,
  type FilePreviewSource,
} from '../../ports/file-preview.js';
import {
  FileEntryKinds,
  type DirectoryAction,
  type DirectoryIssue,
  type FileEntry,
  type FileSystemPort,
} from '../../ports/file-system.js';
import { normalizePosix, posixBasename, posixDirname, posixJoin } from './posix-path.js';

export interface WebVirtualFile {
  content: string;
  readOnly: boolean;
}

export interface WebFileSystemBundle {
  readonly fileSystem: FileSystemPort;
  readonly editorFile: EditorFilePort;
  readonly filePreviewSource: FilePreviewSource;
  readonly setFile: (filePath: string, content: string, options?: { readonly readOnly?: boolean }) => void;
  readonly getFile: (filePath: string) => WebVirtualFile | undefined;
}

const encoder = new TextEncoder();

function simpleDigest(text: string): string {
  let hash = 0x811c9dc5;
  const bytes = encoder.encode(text);
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i] ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function createWebFileSystem(
  initialFiles: Readonly<Record<string, { readonly content: string; readonly readOnly?: boolean }>>,
  optionsOrOnSave?:
    | ((filePath: string, content: string) => void)
    | {
        readonly storage?: WebStorageLike;
        readonly storagePrefix?: string;
        readonly onSave?: (filePath: string, content: string) => void;
      },
): WebFileSystemBundle {
  const onSave = typeof optionsOrOnSave === 'function' ? optionsOrOnSave : optionsOrOnSave?.onSave;
  const storage = typeof optionsOrOnSave === 'object' ? optionsOrOnSave.storage : undefined;
  const storagePrefix = (typeof optionsOrOnSave === 'object' ? optionsOrOnSave.storagePrefix : undefined) ?? 'jim.web.';

  const files = new Map<string, WebVirtualFile>();
  for (const [rawPath, spec] of Object.entries(initialFiles)) {
    const norm = normalizePosix(rawPath);
    const persisted = !spec.readOnly && storage ? storage.getItem(`${storagePrefix}${norm}`) : null;
    files.set(norm, {
      content: persisted ?? spec.content,
      readOnly: Boolean(spec.readOnly),
    });
  }

  const fileSystem: FileSystemPort = {
    loadEntries(cwd: string): readonly FileEntry[] {
      const dir = normalizePosix(cwd);
      const prefix = dir === '/' ? '/' : `${dir}/`;
      const dirs = new Set<string>();
      const out: FileEntry[] = [];

      if (dir !== '/') {
        out.push({
          kind: FileEntryKinds.Parent,
          name: '..',
          path: posixDirname(dir),
        });
      }

      for (const fullPath of files.keys()) {
        if (!fullPath.startsWith(prefix)) continue;
        const rest = fullPath.slice(prefix.length);
        const slash = rest.indexOf('/');
        if (slash >= 0) {
          const subName = rest.slice(0, slash);
          if (!dirs.has(subName)) {
            dirs.add(subName);
            out.push({
              kind: FileEntryKinds.Directory,
              name: subName,
              path: posixJoin(dir, subName),
            });
          }
        } else if (rest.length > 0) {
          out.push({
            kind: FileEntryKinds.File,
            name: rest,
            path: fullPath,
          });
        }
      }

      return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    describeDirectoryIssue(_action: DirectoryAction, cwd: string, cause: Error | string): DirectoryIssue {
      return {
        title: `Directory unavailable: ${posixBasename(cwd)}`,
        message: typeof cause === 'string' ? cause : cause.message,
      };
    },

    dirname: posixDirname,
    join: posixJoin,
    resolve: posixJoin,
  };

  const editorFile: EditorFilePort = {
    loadEditorFile(filePath: string): EditorFileLoadResult {
      const normalized = normalizePosix(filePath);
      const entry = files.get(normalized);
      if (!entry) return missingEditorFile(normalized);
      return {
        kind: EditorFileLoadKinds.File,
        lines: entry.content.split('\n'),
        readOnly: entry.readOnly,
        fingerprint: {
          algorithm: EditorFileFingerprintAlgorithms.Sha256,
          digest: simpleDigest(entry.content),
          byteLength: encoder.encode(entry.content).byteLength,
        },
      };
    },

    saveEditorFile(filePath: string, lines: readonly string[]): void {
      const normalized = normalizePosix(filePath);
      const existing = files.get(normalized);
      if (existing?.readOnly) return;
      const content = lines.join('\n');
      files.set(normalized, { content, readOnly: false });
      try {
        storage?.setItem(`${storagePrefix}${normalized}`, content);
      } catch {
        // Ignore storage quota/private-mode errors.
      }
      onSave?.(normalized, content);
    },
  };

  const filePreviewSource: FilePreviewSource = {
    loadFilePreview(filePath: string): FilePreviewResult {
      const entry = files.get(normalizePosix(filePath));
      if (!entry) return { kind: FilePreviewKinds.Unavailable };
      const allLines = entry.content.split('\n');
      const truncated = allLines.length > FILE_PREVIEW_MAX_LINES;
      return {
        kind: FilePreviewKinds.Loaded,
        lines: truncated ? allLines.slice(0, FILE_PREVIEW_MAX_LINES) : allLines,
        truncated,
      };
    },
  };

  return {
    fileSystem,
    editorFile,
    filePreviewSource,
    setFile(filePath: string, content: string, options?: { readonly readOnly?: boolean }): void {
      const normalized = normalizePosix(filePath);
      const prev = files.get(normalized);
      files.set(normalized, {
        content,
        readOnly: options?.readOnly ?? prev?.readOnly ?? false,
      });
    },
    getFile(filePath: string): WebVirtualFile | undefined {
      return files.get(normalizePosix(filePath));
    },
  };
}
