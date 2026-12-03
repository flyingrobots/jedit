import { QUIT } from '@flyingrobots/bijou-tui';
import {
  createCanvas2dPresenter,
  mountBijouCanvas,
  type BijouCanvasContainer,
  type Canvas2dContextLike,
  type Canvas2dElementLike,
} from '@flyingrobots/bijou-web';
import { createWorkspaceRuntime } from '../app/workspace/runtime.js';
import type { WorkspaceModel } from '../app/workspace/model.js';
import { createWebFileSystem, type WebStorageLike } from '../adapters/web/web-filesystem.js';
import { createWebWorkspaceDependencies } from '../adapters/web/web-workspace-deps.js';

export interface MountJimBrowserOptions {
  readonly files: Readonly<Record<string, { readonly content: string; readonly readOnly?: boolean }>>;
  readonly initialFile?: string;
  readonly workingDirectory?: string;
  readonly storage?: WebStorageLike;
  readonly onChange?: (filePath: string, content: string) => void;
  readonly onSave?: (filePath: string, content: string) => void;
}

export interface JimBrowserFileOptions {
  readonly readOnly?: boolean;
}

export interface JimBrowserHandle {
  setFile(filePath: string, content: string, options?: JimBrowserFileOptions): void;
  getFile(filePath: string): string | undefined;
  paint(): void;
  stop(): Promise<void>;
}

const CELL_W = 8.4;
const CELL_H = 17;

function buildWorkspaceApp(
  container: HTMLElement,
  options: MountJimBrowserOptions,
  fsBundle: ReturnType<typeof createWebFileSystem>,
) {
  const rect = container.getBoundingClientRect();
  const deps = createWebWorkspaceDependencies({
    fsBundle,
    initialColumns: Math.max(40, Math.floor((rect.width || 640) / CELL_W)),
    initialRows: Math.max(16, Math.floor((rect.height || 440) / CELL_H)),
    initialWorkingDirectory: options.workingDirectory ?? '/workspace',
    onBufferChanged: (path, text) => {
      if (path) options.onChange?.(path, text);
    },
  });
  const runtime = createWorkspaceRuntime(deps);
  return {
    init: () => runtime.init(),
    update: (msg: Parameters<typeof runtime.update>[0], model: WorkspaceModel): ReturnType<typeof runtime.update> => {
      const [nextModel, nextCmds] = runtime.update(msg, model);
      return [
        nextModel.quitConfirmOpen ? { ...nextModel, quitConfirmOpen: false } : nextModel,
        nextCmds.map((cmd) => (emit: Parameters<typeof cmd>[0], caps: Parameters<typeof cmd>[1]) =>
          Promise.resolve(cmd(emit, caps)).then((out) => (out === QUIT ? undefined : out)),
        ),
      ];
    },
    view: (model: WorkspaceModel) => runtime.view(model),
  };
}

function wrapContext2d(ctx: CanvasRenderingContext2D): Canvas2dContextLike {
  return {
    get fillStyle() { return typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '#000'; },
    set fillStyle(v: string) { ctx.fillStyle = v; },
    get strokeStyle() { return typeof ctx.strokeStyle === 'string' ? ctx.strokeStyle : '#000'; },
    set strokeStyle(v: string) { ctx.strokeStyle = v; },
    get font() { return ctx.font; },
    set font(v: string) { ctx.font = v; },
    get textBaseline() { return ctx.textBaseline; },
    set textBaseline(v: string) {
      if (v === 'top' || v === 'middle' || v === 'bottom') ctx.textBaseline = v;
    },
    get globalAlpha() { return ctx.globalAlpha; },
    set globalAlpha(v: number) { ctx.globalAlpha = v; },
    get lineWidth() { return ctx.lineWidth; },
    set lineWidth(v: number) { ctx.lineWidth = v; },
    setTransform: (...args: Parameters<Canvas2dContextLike['setTransform']>) => ctx.setTransform(...args),
    fillRect: (x, y, w, h) => ctx.fillRect(x, y, w, h),
    fillText: (t, x, y) => ctx.fillText(t, x, y),
    beginPath: () => ctx.beginPath(),
    moveTo: (x, y) => ctx.moveTo(x, y),
    lineTo: (x, y) => ctx.lineTo(x, y),
    stroke: () => ctx.stroke(),
  };
}

function wrapCanvasElement(canvas: HTMLCanvasElement): Canvas2dElementLike {
  return {
    get width() { return canvas.width; },
    set width(v: number) { canvas.width = v; },
    get height() { return canvas.height; },
    set height(v: number) { canvas.height = v; },
    getContext(type: '2d') {
      const ctx = canvas.getContext(type);
      return ctx ? wrapContext2d(ctx) : null;
    },
  };
}

export async function mountJimBrowser(
  container: HTMLElement & BijouCanvasContainer,
  options: MountJimBrowserOptions,
): Promise<JimBrowserHandle> {
  const fsBundle = createWebFileSystem(options.files, {
    storage: options.storage,
    onSave: options.onSave,
  });
  const app = buildWorkspaceApp(container, options, fsBundle);
  const basePresenter = createCanvas2dPresenter({ cellWidth: CELL_W, cellHeight: CELL_H });
  const mounted = await mountBijouCanvas(app, container, {
    backend: 'canvas2d',
    presenters: { canvas2d: (canvas, init) => basePresenter(wrapCanvasElement(canvas), init) },
    createCanvas: () => document.createElement('canvas'),
    cellPx: { width: CELL_W, height: CELL_H },
  });

  return {
    setFile(filePath, content, fileOpts) {
      fsBundle.setFile(filePath, content, fileOpts);
    },
    getFile: (filePath) => fsBundle.getFile(filePath)?.content,
    paint() {
      // Repaints are driven by mountBijouCanvas's animation-frame presenter loop.
    },
    stop: () => mounted.stop(),
  };
}
