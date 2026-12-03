import { LeaderKey } from '../../domain/leader-key.js';
import { FILEPATH_STYLE, type FilepathStyle } from '../../ports/filepath-style.js';
import { FOOTER_LAYOUT, type FooterLayout, type FooterPreferencesPort } from '../../ports/footer-preferences.js';
import { GRAFT_DIAGNOSTIC_STATUS, type GraftDiagnosticsPort } from '../../ports/graft-diagnostics.js';
import {
  GraftProjectionPostures,
  GraftProjectionSlotStates,
  GraftProjectionSources,
  type GraftSessionPort,
} from '../../ports/graft-session.js';
import type { JimSettingsPort } from '../../ports/jim-settings.js';
import type { PreviewHighlighter, SourceHighlighter } from '../../ports/source-highlighter.js';
import { createWorkspaceProductionTextSession } from '../workspace-production-text-session.js';
import {
  createStartupFileDrawerAnimationCmd,
  createWorkspaceDrawerAnimationCmd,
  createWorkspaceNotificationTickCmd,
  createWorkspaceTimeTickCmd,
} from '../workspace-animation-commands.js';
import { BijouI18nAdapter } from '../bijou-i18n-adapter.js';
import { resolveInitialJeditTheme } from '../../ui/jedit-themes.js';
import type { createWorkspaceRuntime } from '../../app/workspace/runtime.js';
import { createWebEchoHost } from './web-echo-host.js';
import type { WebFileSystemBundle } from './web-filesystem.js';

export type WebWorkspaceRuntimeDependencies = Parameters<typeof createWorkspaceRuntime>[0];

export function createWebWorkspaceDependencies(options: {
  readonly fsBundle: WebFileSystemBundle;
  readonly initialColumns: number;
  readonly initialRows: number;
  readonly initialWorkingDirectory: string;
  readonly onBufferChanged?: (projectionPath: string | null, text: string) => void;
}): WebWorkspaceRuntimeDependencies {
  const nowMs = () => Date.now();
  let layout: FooterLayout = FOOTER_LAYOUT.Focused;
  let filepathStyle: FilepathStyle = FILEPATH_STYLE.GitRoot;
  let leaderKey = LeaderKey.Default;

  const footerPreferences: FooterPreferencesPort = {
    loadLayout: () => layout,
    saveLayout: (next) => {
      layout = next;
      return { ok: true };
    },
    loadFilepaths: () => filepathStyle,
    saveFilepaths: (next) => {
      filepathStyle = next;
      return { ok: true };
    },
  };

  const jimSettings: JimSettingsPort = {
    load: () => ({ leaderKey }),
    saveLeader: (next) => {
      leaderKey = next;
      return undefined;
    },
  };

  const graftDiagnostics: GraftDiagnosticsPort = {
    loadDiagnostics: async () => ({
      title: 'Web Runtime',
      summary: 'Running in browser via @flyingrobots/bijou-web',
      rows: [{ label: 'Echo Host', value: 'in-memory TS', status: GRAFT_DIAGNOSTIC_STATUS.Ok }],
    }),
    failedDiagnostics: (req) => ({
      title: 'Web Runtime',
      summary: req.message,
      rows: [],
    }),
  };

  const graftSession: GraftSessionPort = {
    loadGraftInfo: async (req) => ({
      path: req.filePath,
      relativePath: req.filePath,
      dirty: req.dirty,
      projectionSource: GraftProjectionSources.LiveBuffer,
      projectionPosture: GraftProjectionPostures.Current,
      outlineItems: [],
      changeLines: [],
      edictCoreProjection: { state: GraftProjectionSlotStates.NotRequested, summaryLines: [] },
      echoTargetIrProjection: { state: GraftProjectionSlotStates.NotRequested, summaryLines: [] },
    }),
    failedGraftInfo: (req) => ({
      path: req.filePath,
      relativePath: req.filePath,
      dirty: req.dirty,
      projectionSource: GraftProjectionSources.Unavailable,
      projectionPosture: GraftProjectionPostures.Unavailable,
      outlineItems: [],
      changeLines: [],
      error: req.message,
    }),
    closeConnection: async () => {},
  };

  const highlighter: SourceHighlighter & PreviewHighlighter = {
    highlight: async (input) => ({ path: input.path, partial: false, spans: [] }),
    highlightPreview: async (input) => ({ path: input.path, partial: false, spans: [] }),
  };

  const echoHost = createWebEchoHost(options.onBufferChanged);
  const productionTextSession = createWorkspaceProductionTextSession(echoHost);

  return {
    footerPreferences,
    jimSettings,
    filePreviewSource: options.fsBundle.filePreviewSource,
    initialColumns: options.initialColumns,
    initialRows: options.initialRows,
    initialWorkingDirectory: options.initialWorkingDirectory,
    fileSystem: options.fsBundle.fileSystem,
    editorFile: options.fsBundle.editorFile,
    graftDiagnostics,
    productionTextSession,
    graftSession,
    sourceHighlighter: highlighter,
    previewHighlighter: highlighter,
    profiler: {
      nowMs,
      memoryUsage: () => ({
        rssBytes: 0,
        heapUsedBytes: 0,
        heapTotalBytes: 0,
        externalBytes: 0,
        arrayBuffersBytes: 0,
      }),
      beginTrace: async () => ({
        filePath: 'web-memory',
        append: async () => {},
        close: async () => {},
      }),
      appendTraceFrame: async () => {},
      endTrace: async () => {},
    },
    profileOnStartup: false,
    initialModel: {
      gitRoot: options.initialWorkingDirectory,
      entries: options.fsBundle.fileSystem.loadEntries(options.initialWorkingDirectory),
      searchRoot: options.initialWorkingDirectory,
      jeditTheme: resolveInitialJeditTheme(undefined),
      i18n: new BijouI18nAdapter(),
      nowMs: nowMs(),
      footerLayout: footerPreferences.loadLayout(),
      filepathStyle: footerPreferences.loadFilepaths(),
    },
    nowMs,
    createTimeTickCmd: createWorkspaceTimeTickCmd,
    createNotificationTickCmd: createWorkspaceNotificationTickCmd,
    createDrawerAnimationCmd: createWorkspaceDrawerAnimationCmd,
    createStartupFileDrawerAnimationCmd,
  };
}
