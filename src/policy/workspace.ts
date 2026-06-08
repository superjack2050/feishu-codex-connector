import { homedir, platform } from 'node:os';
import { parse, resolve, dirname, basename } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { expandTilde, tempRoot } from '../config/paths.js';

export type WorkspaceRejectReason =
  | 'empty-cwd'
  | 'relative-cwd'
  | 'missing-cwd'
  | 'not-directory'
  | 'broad-cwd'
  | 'inaccessible-cwd';

export type WorkspaceResult =
  | { ok: true; cwdRealpath: string }
  | { ok: false; reason: WorkspaceRejectReason; userVisible: string };

export async function resolveWorkspace(input: string | undefined): Promise<WorkspaceResult> {
  if (!input || input.trim().length === 0) {
    return reject('empty-cwd', 'No workspace is configured. Use /cd <absolute-path> first.');
  }
  const expanded = expandTilde(input.trim());
  if (!isAbsolutePath(expanded)) {
    return reject('relative-cwd', 'Workspace must be an absolute path.');
  }
  let resolved: string;
  try {
    resolved = await realpath(expanded);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return reject(code === 'ENOENT' ? 'missing-cwd' : 'inaccessible-cwd', 'Workspace path is not accessible.');
  }
  const info = await stat(resolved).catch(() => undefined);
  if (!info) return reject('missing-cwd', 'Workspace path does not exist.');
  if (!info.isDirectory()) return reject('not-directory', 'Workspace path is not a directory.');
  if (isBroadWorkspace(resolved)) {
    return reject('broad-cwd', 'Workspace is too broad. Pick a project directory instead.');
  }
  return { ok: true, cwdRealpath: resolved };
}

export function isBroadWorkspace(path: string): boolean {
  const resolved = resolve(path);
  const root = parse(resolved).root;
  const home = resolve(homedir());
  const userRoot = dirname(home);
  const desktop = resolve(home, 'Desktop');
  const downloads = resolve(home, 'Downloads');
  const tmp = tempRoot();
  if (resolved === root || resolved === home || resolved === userRoot || resolved === desktop || resolved === downloads || resolved === tmp) {
    return true;
  }
  if (platform() !== 'win32') {
    const systemRoots = ['/bin', '/sbin', '/usr', '/usr/bin', '/usr/local', '/etc', '/var', '/private', '/System', '/Library', '/Applications', '/Volumes'];
    if (systemRoots.includes(resolved)) return true;
    if (dirname(resolved) === '/Volumes') return true;
  } else {
    const lower = resolved.toLowerCase();
    const base = basename(lower);
    if (['windows', 'program files', 'program files (x86)', 'programdata'].includes(base)) return true;
  }
  return false;
}

function isAbsolutePath(path: string): boolean {
  return resolve(path) === path;
}

function reject(reason: WorkspaceRejectReason, userVisible: string): WorkspaceResult {
  return { ok: false, reason, userVisible };
}
