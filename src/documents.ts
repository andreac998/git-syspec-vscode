import * as vscode from 'vscode';
import { SyspecClient } from './cli';

export const SPEC_URI_SCHEME = 'syspec-spec';

export function buildSpecUri(workspaceDir: string, specPath: string, ref?: string): vscode.Uri {
  const params = new URLSearchParams();
  params.set('cwd', workspaceDir);
  if (ref) {
    params.set('ref', ref);
  }
  return vscode.Uri.from({
    scheme: SPEC_URI_SCHEME,
    path: '/' + specPath.replace(/^\/+/, ''),
    query: params.toString()
  });
}

export class SpecDocumentProvider implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  public readonly onDidChange = this.emitter.event;

  constructor(private readonly client: SyspecClient) {}

  public refresh(uri: vscode.Uri): void {
    this.emitter.fire(uri);
  }

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = new URLSearchParams(uri.query);
    const cwd = params.get('cwd') || '';
    const ref = params.get('ref') || undefined;
    const specPath = uri.path.replace(/^\/+/, '');

    if (!cwd || !specPath) {
      return '// Invalid syspec-spec URI';
    }

    const env = await this.client.show(cwd, specPath, ref);
    if (!env.ok || !env.data) {
      return `// Failed loading specification ${specPath}: ${env.error?.message || 'unknown error'}`;
    }

    const data = env.data;
    if (data.kind === 'directory') {
      const lines = [
        `# Directory Specification: ${data.specPath}`,
        `# SHA-256: ${data.specSha256}`,
        `# Commit:  ${data.resolvedCommit || '-'}`,
        ''
      ];
      for (const e of data.entries || []) {
        lines.push(`${e.sha256.slice(0, 12)}  ${e.size}B  ${e.relPath}${e.isBinary ? ' [binary]' : ''}`);
      }
      return lines.join('\n') + '\n';
    }
    if (data.isBinary) {
      return `[Binary specification: ${data.specPath}, ${data.size} bytes, sha256=${data.specSha256}]`;
    }
    if (data.truncated) {
      return `[Truncated specification: ${data.specPath}, ${data.size} bytes, sha256=${data.specSha256}]`;
    }
    return data.content || '';
  }
}
