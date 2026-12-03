import { type Surface } from '@flyingrobots/bijou';
import { createWorkspaceRuntime } from '../app/workspace/runtime.js';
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

export interface JimBrowserHandle {
  setFile(filePath: string, content: string, options?: { readonly readOnly?: boolean }): void;
  getFile(filePath: string): string | undefined;
  paint(): void;
  stop(): void;
}

function toCssColor(color: unknown, fallback?: string): string | undefined {
  if (typeof color === 'string') return color;
  if (color && typeof color === 'object' && 'hex' in color) {
    return String((color as { hex: unknown }).hex);
  }
  return fallback;
}

function renderSurfaceToCanvas(
  surface: Surface,
  canvas: HTMLCanvasElement,
  cellW: number,
  cellH: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = surface.width * cellW;
  const cssH = surface.height * cellH;
  if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
    canvas.width = Math.max(1, Math.floor(cssW * dpr));
    canvas.height = Math.max(1, Math.floor(cssH * dpr));
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#070a12';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.textBaseline = 'top';
  ctx.font = '13px "JetBrains Mono", "SF Mono", ui-monospace, monospace';

  for (let row = 0; row < surface.height; row += 1) {
    for (let col = 0; col < surface.width; col += 1) {
      const cell = surface.get(col, row);
      const x = col * cellW;
      const y = row * cellH;
      const bg = toCssColor(cell.bg);
      if (bg) {
        ctx.fillStyle = bg;
        ctx.fillRect(x, y, cellW + 0.5, cellH + 0.5);
      }
      if (!cell.empty && cell.char && cell.char !== ' ') {
        ctx.fillStyle = toCssColor(cell.fg, '#e2e8f0') ?? '#e2e8f0';
        ctx.fillText(cell.char, x, y + 2);
      }
    }
  }
}

function mapDomKey(event: KeyboardEvent): { key: string; ctrl: boolean; alt: boolean; shift: boolean } {
  const map: Record<string, string> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    Enter: 'enter',
    Escape: 'escape',
    Backspace: 'backspace',
    Delete: 'delete',
    Tab: 'tab',
    Home: 'home',
    End: 'end',
    PageUp: 'pageup',
    PageDown: 'pagedown',
  };
  return {
    key: map[event.key] ?? (event.key.length === 1 ? event.key : event.key.toLowerCase()),
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
}

export function mountJimBrowser(
  container: HTMLElement,
  options: MountJimBrowserOptions,
): JimBrowserHandle {
  const cwd = options.workingDirectory ?? '/workspace';
  const fsBundle = createWebFileSystem(options.files, {
    storage: options.storage,
    onSave: options.onSave,
  });

  const cellW = 8.4;
  const cellH = 17;
  const rect = container.getBoundingClientRect();
  const cols = Math.max(40, Math.floor((rect.width || 640) / cellW));
  const rows = Math.max(16, Math.floor((rect.height || 440) / cellH));

  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.tabIndex = 0;
  container.replaceChildren(canvas);

  const deps = createWebWorkspaceDependencies({
    fsBundle,
    initialColumns: cols,
    initialRows: rows,
    initialWorkingDirectory: cwd,
    onBufferChanged: (path, text) => {
      if (path) options.onChange?.(path, text);
    },
  });

  const runtime = createWorkspaceRuntime(deps);
  let [model, cmds] = runtime.init();
  let stopped = false;

  const paint = () => {
    if (stopped) return;
    const view = runtime.view(model);
    if (view && typeof view === 'object' && 'width' in view && 'height' in view && 'get' in view) {
      renderSurfaceToCanvas(view as Surface, canvas, cellW, cellH);
    }
  };

  const dispatch = (msg: Parameters<typeof runtime.update>[0]) => {
    if (stopped) return;
    const [nextModel, nextCmds] = runtime.update(msg, model);
    model = nextModel;
    paint();
    runCmds(nextCmds);
  };

  const pulseListeners = new Set<(dt: number) => void>();
  let rafId = 0;
  let lastFrameMs = performance.now();

  const stepPulse = (now: number) => {
    if (stopped) return;
    const dt = Math.min(0.1, Math.max(0, (now - lastFrameMs) / 1000));
    lastFrameMs = now;
    if (pulseListeners.size > 0) {
      for (const listener of pulseListeners) {
        listener(dt);
      }
      rafId = window.requestAnimationFrame(stepPulse);
    } else {
      rafId = 0;
    }
  };

  const capabilities = {
    onPulse: (cb: (dt: number) => void) => {
      pulseListeners.add(cb);
      if (!rafId && !stopped) {
        lastFrameMs = performance.now();
        rafId = window.requestAnimationFrame(stepPulse);
      }
      return {
        dispose: () => {
          pulseListeners.delete(cb);
        },
      };
    },
    sleep: (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
    now: () => performance.now(),
  };

  const runCmds = (cmdList: readonly unknown[]) => {
    for (const cmd of cmdList) {
      if (typeof cmd === 'function') {
        const emit = (msg: unknown) => {
          if (msg && typeof msg === 'object' && 'type' in msg) {
            dispatch(msg as Parameters<typeof runtime.update>[0]);
          }
        };
        void Promise.resolve(
          (cmd as (emitFn: (msg: unknown) => void, caps: typeof capabilities) => unknown)(
            emit,
            capabilities,
          ),
        ).then((out) => {
          if (out && typeof out === 'object' && 'type' in out) {
            dispatch(out as Parameters<typeof runtime.update>[0]);
          }
        });
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey) return;
    event.preventDefault();
    const mapped = mapDomKey(event);
    dispatch({ type: 'key', ...mapped } as unknown as Parameters<typeof runtime.update>[0]);
  };

  canvas.addEventListener('keydown', onKeyDown);
  paint();
  runCmds(cmds);

  return {
    setFile(filePath: string, content: string, fileOpts?: { readonly readOnly?: boolean }): void {
      fsBundle.setFile(filePath, content, fileOpts);
      paint();
    },
    getFile(filePath: string): string | undefined {
      return fsBundle.getFile(filePath)?.content;
    },
    paint,
    stop(): void {
      stopped = true;
      pulseListeners.clear();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      canvas.removeEventListener('keydown', onKeyDown);
    },
  };
}
