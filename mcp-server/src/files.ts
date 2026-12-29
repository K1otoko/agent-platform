import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ApiError } from '@agent-platform/shared';

export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

export class FileTools {
  constructor(private readonly workDir: string) {}

  async root(): Promise<string> {
    await fs.mkdir(this.workDir, { recursive: true });
    return fs.realpath(this.workDir);
  }

  private async resolveExisting(root: string, inputPath: string): Promise<string> {
    const candidate = path.isAbsolute(inputPath) ? path.resolve(inputPath) : path.resolve(root, inputPath);
    if (!isInside(root, candidate)) throw new ApiError('PATH_FORBIDDEN', 'Path is outside WORK_DIR');
    let real: string;
    try {
      real = await fs.realpath(candidate);
    } catch {
      throw new ApiError('NOT_FOUND', `Path not found: ${inputPath}`);
    }
    if (!isInside(root, real)) throw new ApiError('PATH_FORBIDDEN', 'Resolved path escapes WORK_DIR');
    return real;
  }

  private async resolveForWrite(root: string, inputPath: string): Promise<string> {
    const candidate = path.isAbsolute(inputPath) ? path.resolve(inputPath) : path.resolve(root, inputPath);
    if (!isInside(root, candidate)) throw new ApiError('PATH_FORBIDDEN', 'Path is outside WORK_DIR');
    if (await pathExists(candidate)) {
      const real = await fs.realpath(candidate);
      if (!isInside(root, real)) throw new ApiError('PATH_FORBIDDEN', 'Resolved path escapes WORK_DIR');
      return real;
    }
    let ancestor = path.dirname(candidate);
    while (!(await pathExists(ancestor))) {
      const next = path.dirname(ancestor);
      if (next === ancestor) break;
      ancestor = next;
    }
    const realAncestor = await fs.realpath(ancestor);
    if (realAncestor !== root && !isInside(root, realAncestor)) {
      throw new ApiError('PATH_FORBIDDEN', 'Parent directory escapes WORK_DIR');
    }
    await fs.mkdir(path.dirname(candidate), { recursive: true });
    const realParent = await fs.realpath(path.dirname(candidate));
    if (!isInside(root, realParent)) throw new ApiError('PATH_FORBIDDEN', 'Parent directory escapes WORK_DIR');
    return candidate;
  }

  async read(inputPath: string): Promise<{ path: string; content: string; bytes: number }> {
    const root = await this.root();
    const real = await this.resolveExisting(root, inputPath);
    const stat = await fs.stat(real);
    if (!stat.isFile()) throw new ApiError('VALIDATION_FAILED', 'Path is not a regular file');
    if (stat.size > 2_000_000) throw new ApiError('VALIDATION_FAILED', 'File exceeds 2 MB read limit');
    const content = await fs.readFile(real, 'utf8');
    return { path: path.relative(root, real), content, bytes: stat.size };
  }

  async write(inputPath: string, content: string): Promise<{ path: string; bytes: number }> {
    const root = await this.root();
    const target = await this.resolveForWrite(root, inputPath);
    await fs.writeFile(target, content, 'utf8');
    return { path: path.relative(root, target), bytes: Buffer.byteLength(content, 'utf8') };
  }

  async delete(inputPath: string): Promise<{ path: string; deleted: true }> {
    const root = await this.root();
    const real = await this.resolveExisting(root, inputPath);
    await fs.rm(real, { recursive: true, force: false });
    return { path: path.relative(root, real), deleted: true };
  }

  screenshotPath(): { absolute: string; name: string } {
    const name = `shot_${randomBytes(9).toString('hex')}.png`;
    return { absolute: path.join(this.workDir, 'screenshots', name), name };
  }
}
