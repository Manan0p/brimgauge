import { resolve, sep } from 'node:path';
import { homedir } from 'node:os';

export const SAFE_CONV_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function resolveSafeBrainPath(brainBase, conversationId) {
  if (!conversationId || typeof conversationId !== 'string') return null;
  if (!SAFE_CONV_ID_RE.test(conversationId)) return null;
  const resolvedBase = resolve(brainBase);
  const safePrefix = resolvedBase.endsWith(sep) ? resolvedBase : resolvedBase + sep;
  const candidate = resolve(resolvedBase, conversationId);
  const isWin = process.platform === 'win32';
  const candNorm = isWin ? candidate.toLowerCase() : candidate;
  const prefNorm = isWin ? safePrefix.toLowerCase() : safePrefix;
  if (!candNorm.startsWith(prefNorm)) return null;
  return candidate;
}

export function redactHomePath(fullPath, home = homedir()) {
  if (!fullPath) return '';
  const normFull = String(fullPath).replace(/\\/g, '/');
  const normHome = String(home || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const caseInsensitive = /^[a-z]:\//i.test(normHome);
  const fullCmp = caseInsensitive ? normFull.toLowerCase() : normFull;
  const homeCmp = caseInsensitive ? normHome.toLowerCase() : normHome;
  if (normHome && fullCmp.startsWith(homeCmp)) {
    const rest = normFull.slice(normHome.length);
    if (rest === '' || rest.startsWith('/')) return '~' + rest;
  }
  return normFull;
}
