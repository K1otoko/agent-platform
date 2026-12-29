import fs from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { ApiError, truncateToTokens } from '@agent-platform/shared';
import { isInside } from './files.js';

function safeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL'];
  const result: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = env[key] ?? process.env[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export class ShellTools {
  constructor(
    private readonly workDir: string,
    private readonly allowlist: string[],
  ) {}

  async run(input: { cmd: string; args?: string[] | undefined; cwd?: string | undefined }): Promise<{
    exitCode: number | undefined;
    stdout: string;
    stderr: string;
    truncated: boolean;
  }> {
    if (!this.allowlist.includes(input.cmd)) {
      throw new ApiError('PATH_FORBIDDEN', `Command is not in SHELL_ALLOWLIST: ${input.cmd}`);
    }
    await fs.mkdir(this.workDir, { recursive: true });
    const root = await fs.realpath(this.workDir);
    let cwd = root;
    if (input.cwd !== undefined) {
      const candidate = path.isAbsolute(input.cwd) ? path.resolve(input.cwd) : path.resolve(root, input.cwd);
      if (!isInside(root, candidate)) throw new ApiError('PATH_FORBIDDEN', 'cwd is outside WORK_DIR');
      let real: string;
      try {
        real = await fs.realpath(candidate);
      } catch {
        throw new ApiError('NOT_FOUND', `cwd not found: ${input.cwd}`);
      }
      if (!isInside(root, real) && real !== root) throw new ApiError('PATH_FORBIDDEN', 'cwd escapes WORK_DIR');
      const stat = await fs.stat(real);
      if (!stat.isDirectory()) throw new ApiError('VALIDATION_FAILED', 'cwd is not a directory');
      cwd = real;
    }
    const result = await execa(input.cmd, input.args ?? [], {
      cwd,
      shell: false,
      reject: false,
      timeout: 30_000,
      env: safeEnv(process.env),
      windowsHide: true,
      maxBuffer: 2_000_000,
    });
    const stdout = truncateToTokens(result.stdout ?? '', 4000);
    const stderr = truncateToTokens(result.stderr ?? '', 2000);
    return {
      exitCode: result.exitCode,
      stdout: stdout.text,
      stderr: stderr.text,
      truncated: stdout.truncated || stderr.truncated,
    };
  }
}
