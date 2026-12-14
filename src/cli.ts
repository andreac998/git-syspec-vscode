import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface SyspecWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface SyspecError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface SyspecEnvelope<T = Record<string, unknown>> {
  schemaVersion: number;
  version: string;
  command: string;
  ok: boolean;
  exitCode: number;
  warnings?: SyspecWarning[];
  error?: SyspecError;
  data?: T;
}

export interface BuildingInfo {
  assignee?: string;
  branch?: string;
  startedAt: string;
  targetSpecSha256?: string;
  note?: string;
}

export interface SpecDriftItem {
  specPath: string;
  kind?: string;
  status: string;
  signals?: string[];
  expectedSha256?: string;
  currentSha256?: string;
  commitSha?: string;
  building?: BuildingInfo;
  fromPath?: string;
  toPath?: string;
  shiftedFiles?: string[];
}

export interface OpenProposal {
  specPath?: string;
  branch: string;
  patchPath?: string;
  commitSha?: string;
  createdAt?: string;
  source: string;
}

export interface DriftReport {
  mode: string;
  pinnedRef?: string;
  resolvedCommit?: string;
  updateAvailable: boolean;
  upstreamLatest?: string;
  refDiverged: boolean;
  hasBlockingDrift: boolean;
  specs: SpecDriftItem[];
  openProposals: OpenProposal[];
}

export interface ShowResult {
  specPath: string;
  kind: string;
  specSha256: string;
  resolvedCommit?: string;
  size: number;
  isBinary: boolean;
  truncated: boolean;
  content?: string;
  entries?: Array<{ relPath: string; sha256: string; size: number; isBinary: boolean }>;
}

export interface DiffResult {
  specPath: string;
  kind: string;
  status: string;
  baseCommit?: string;
  targetCommit?: string;
  baseSpecSha256?: string;
  targetSpecSha256?: string;
  hasChanges: boolean;
  isBinary?: boolean;
  truncated?: boolean;
  unifiedDiff?: string;
  filesChanged?: string[];
}

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
  remediation?: string;
}

export interface DoctorReport {
  healthy: boolean;
  checks: DoctorCheck[];
}

export interface ConfigMapping {
  specPath: string;
  files?: string[];
  watchedFiles?: string[];
}

export interface SyspecConfig {
  mappings?: ConfigMapping[];
}

export interface ClientOptions {
  binaryPath?: string;
  timeoutSeconds?: number;
}

export class BinaryNotFoundError extends Error {
  constructor(public readonly executable: string) {
    super(`git-syspec binary not found (${executable})`);
    this.name = 'BinaryNotFoundError';
  }
}

export function resolveExecutable(binaryPath?: string): { cmd: string; prefixArgs: string[] } {
  const custom = (binaryPath || '').trim();
  if (custom) {
    return { cmd: custom, prefixArgs: [] };
  }
  return { cmd: 'git-syspec', prefixArgs: [] };
}

export function parseEnvelope<T>(stdout: string): SyspecEnvelope<T> {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error('git-syspec returned empty stdout');
  }
  return JSON.parse(trimmed) as SyspecEnvelope<T>;
}

export function buildNonInteractiveEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    NO_COLOR: '1'
  };
}

export function readLocalConfig(workspaceDir: string): SyspecConfig | null {
  const cfgPath = path.join(workspaceDir, '.syspec.json');
  if (!fs.existsSync(cfgPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as SyspecConfig;
  } catch {
    return null;
  }
}

export class SyspecClient {
  private controllers = new Map<string, AbortController>();

  constructor(private readonly getOptions: () => ClientOptions) {}

  public async run<T>(cwd: string, args: string[], cancelKey?: string): Promise<SyspecEnvelope<T>> {
    const opts = this.getOptions();
    const { cmd, prefixArgs } = resolveExecutable(opts.binaryPath);
    const timeoutSec = Math.max(5, opts.timeoutSeconds || 30);

    if (cancelKey) {
      const prev = this.controllers.get(cancelKey);
      if (prev) {
        prev.abort();
      }
    }
    const controller = new AbortController();
    if (cancelKey) {
      this.controllers.set(cancelKey, controller);
    }

    const fullArgs = [...prefixArgs, ...args];
    if (!fullArgs.includes('--json')) {
      fullArgs.push('--json');
    }

    return new Promise<SyspecEnvelope<T>>((resolve, reject) => {
      execFile(
        cmd,
        fullArgs,
        {
          cwd,
          env: buildNonInteractiveEnv(process.env),
          timeout: timeoutSec * 1000,
          maxBuffer: 20 * 1024 * 1024,
          signal: controller.signal
        },
        (err, stdout, stderr) => {
          if (cancelKey && this.controllers.get(cancelKey) === controller) {
            this.controllers.delete(cancelKey);
          }

          const outText = String(stdout || '').trim();
          if (outText) {
            try {
              resolve(parseEnvelope<T>(outText));
              return;
            } catch {
              // fall through to error handling below
            }
          }

          if (err) {
            const nodeErr = err as NodeJS.ErrnoException;
            if (nodeErr.code === 'ENOENT') {
              reject(new BinaryNotFoundError(cmd));
              return;
            }
            reject(new Error(stderr ? stderr.trim() : err.message));
            return;
          }
          reject(new Error('git-syspec exited with empty output'));
        }
      );
    });
  }

  public drift(cwd: string, fetchRemote: boolean, strictHeuristics: boolean): Promise<SyspecEnvelope<DriftReport>> {
    const args = ['drift'];
    if (fetchRemote) args.push('--fetch');
    if (strictHeuristics) args.push('--strict-heuristics');
    return this.run<DriftReport>(cwd, args, `drift:${cwd}`);
  }

  public show(cwd: string, spec: string, ref?: string): Promise<SyspecEnvelope<ShowResult>> {
    const args = ['show', '--spec', spec];
    if (ref) args.push('--ref', ref);
    return this.run<ShowResult>(cwd, args);
  }

  public diff(cwd: string, spec: string, fetchRemote = false): Promise<SyspecEnvelope<DiffResult>> {
    const args = ['diff', '--spec', spec];
    if (fetchRemote) args.push('--fetch');
    return this.run<DiffResult>(cwd, args);
  }

  public start(cwd: string, spec: string, note?: string): Promise<SyspecEnvelope<Record<string, unknown>>> {
    const args = ['start', '--spec', spec, '--stage'];
    if (note) args.push('--note', note);
    return this.run(cwd, args);
  }

  public mark(cwd: string, spec: string, commit: string): Promise<SyspecEnvelope<Record<string, unknown>>> {
    return this.run(cwd, ['mark', '--spec', spec, '--commit', commit, '--files-mode', 'merge', '--stage']);
  }

  public sync(cwd: string, prune: boolean): Promise<SyspecEnvelope<Record<string, unknown>>> {
    const args = ['sync'];
    if (prune) args.push('--prune');
    return this.run(cwd, args);
  }

  public prune(cwd: string): Promise<SyspecEnvelope<Record<string, unknown>>> {
    return this.run(cwd, ['prune']);
  }

  public doctor(cwd: string, network = false): Promise<SyspecEnvelope<DoctorReport>> {
    const args = ['doctor'];
    if (network) args.push('--network');
    return this.run<DoctorReport>(cwd, args);
  }
}
