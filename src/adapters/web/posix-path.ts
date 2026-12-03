export function posixExtname(filePath: string): string {
  const base = posixBasename(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

export function posixBasename(filePath: string): string {
  const trimmed = filePath.endsWith('/') && filePath.length > 1 ? filePath.slice(0, -1) : filePath;
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function posixDirname(filePath: string): string {
  const trimmed = filePath.endsWith('/') && filePath.length > 1 ? filePath.slice(0, -1) : filePath;
  const idx = trimmed.lastIndexOf('/');
  if (idx < 0) return '.';
  return idx === 0 ? '/' : trimmed.slice(0, idx);
}

export function posixJoin(...parts: readonly string[]): string {
  const joined = parts.filter((p) => p.length > 0).join('/');
  return normalizePosix(joined || '.');
}

export function normalizePosix(filePath: string): string {
  const absolute = filePath.startsWith('/');
  const segments = filePath.split('/');
  const stack: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!absolute) stack.push('..');
    } else {
      stack.push(seg);
    }
  }
  const res = (absolute ? '/' : '') + stack.join('/');
  return res || (absolute ? '/' : '.');
}

export function posixIsAbsolute(filePath: string): boolean {
  return filePath.startsWith('/');
}

export function posixRelative(fromPath: string, toPath: string): string {
  const fromParts = normalizePosix(fromPath).split('/').filter(Boolean);
  const toParts = normalizePosix(toPath).split('/').filter(Boolean);
  let i = 0;
  while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
    i += 1;
  }
  const ups = Array.from({ length: fromParts.length - i }, () => '..');
  return [...ups, ...toParts.slice(i)].join('/');
}
