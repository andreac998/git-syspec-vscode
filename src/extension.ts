import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BinaryNotFoundError, SyspecClient } from './cli';
import { buildSpecUri, SPEC_URI_SCHEME, SpecDocumentProvider } from './documents';
import { SySpecTreeItem, SySpecTreeProvider, WorkspaceState } from './tree';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Git-SySpec');
  const client = new SyspecClient(() => {
    const cfg = vscode.workspace.getConfiguration('syspec');
    return {
      binaryPath: cfg.get<string>('binaryPath', ''),
      timeoutSeconds: cfg.get<number>('timeoutSeconds', 30)
    };
  });

  const treeProvider = new SySpecTreeProvider();
  const docProvider = new SpecDocumentProvider(client);
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'syspecExplorer.focus';

  let binaryWarningShown = false;

  async function handleBinaryError(err: unknown): Promise<void> {
    if (!(err instanceof BinaryNotFoundError)) {
      vscode.window.showErrorMessage(`Git-SySpec error: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (binaryWarningShown) return;
    binaryWarningShown = true;

    const installCmd =
      process.platform === 'win32'
        ? 'npm install -g git-syspec'
        : process.platform === 'darwin'
          ? 'brew install andreac998/tap/git-syspec'
          : 'go install github.com/andreac998/Git-SySpec/cmd/git-syspec@latest';

    const choice = await vscode.window.showWarningMessage(
      'git-syspec binary was not found on PATH.',
      'Copy Install Command',
      'Open Releases Page',
      'Select Binary Path'
    );
    if (choice === 'Copy Install Command') {
      await vscode.env.clipboard.writeText(installCmd);
      vscode.window.showInformationMessage(`Copied: ${installCmd}`);
    } else if (choice === 'Open Releases Page') {
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/andreac998/Git-SySpec/releases/latest'));
    } else if (choice === 'Select Binary Path') {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Select git-syspec binary' });
      if (picked && picked[0]) {
        await vscode.workspace.getConfiguration('syspec').update('binaryPath', picked[0].fsPath, vscode.ConfigurationTarget.Global);
        binaryWarningShown = false;
        await refreshAll(false);
      }
    }
  }

  async function refreshAll(forceFetch?: boolean): Promise<void> {
    const folders = vscode.workspace.workspaceFolders || [];
    const cfg = vscode.workspace.getConfiguration('syspec');
    const doFetch = typeof forceFetch === 'boolean' ? forceFetch : cfg.get<boolean>('fetchOnRefresh', false);
    const strict = cfg.get<boolean>('strictHeuristics', false);

    const states: WorkspaceState[] = [];
    let totalAligned = 0;
    let totalDrifted = 0;
    let anyInitialized = false;

    for (const folder of folders) {
      const cwd = folder.uri.fsPath;
      if (!fs.existsSync(path.join(cwd, '.syspec.json'))) {
        states.push({ folder, initialized: false });
        continue;
      }
      anyInitialized = true;
      try {
        const env = await client.drift(cwd, doFetch, strict);
        if (env.data) {
          states.push({ folder, initialized: true, report: env.data });
          for (const sp of env.data.specs || []) {
            if (sp.status === 'ALIGNED') totalAligned++;
            else if (['SPEC_DRIFT', 'SPEC_MOVED', 'SPEC_REMOVED', 'COMMIT_ORPHANED', 'CASE_MISMATCH', 'FILTER_CHANGED'].includes(sp.status)) {
              totalDrifted++;
            }
          }
        } else {
          states.push({ folder, initialized: true, error: env.error?.message || 'drift failed' });
        }
      } catch (err) {
        if (err instanceof BinaryNotFoundError) {
          await handleBinaryError(err);
        }
        states.push({ folder, initialized: true, error: err instanceof Error ? err.message : String(err) });
      }
    }

    treeProvider.update(states);

    if (!anyInitialized) {
      statusBar.text = '$(info) SySpec: Not initialized';
      statusBar.backgroundColor = undefined;
    } else if (totalDrifted > 0) {
      statusBar.text = `$(warning) SySpec: ${totalDrifted} drifted`;
      statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      statusBar.text = `$(check) SySpec: Aligned (${totalAligned})`;
      statusBar.backgroundColor = undefined;
    }
    statusBar.show();
  }

  async function pickWorkspaceDir(): Promise<string | undefined> {
    const folders = vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) return undefined;
    if (folders.length === 1) return folders[0].uri.fsPath;
    const picked = await vscode.window.showQuickPick(
      folders.map((f) => ({ label: f.name, description: f.uri.fsPath })),
      { placeHolder: 'Select workspace repository' }
    );
    return picked?.description;
  }

  context.subscriptions.push(
    output,
    statusBar,
    vscode.window.registerTreeDataProvider('syspecExplorer', treeProvider),
    vscode.workspace.registerTextDocumentContentProvider(SPEC_URI_SCHEME, docProvider),

    vscode.commands.registerCommand('syspec.checkDrift', () => refreshAll(false)),
    vscode.commands.registerCommand('syspec.checkDriftFetch', () => refreshAll(true)),

    vscode.commands.registerCommand('syspec.viewSpec', async (item?: SySpecTreeItem) => {
      if (!item?.workspaceDir || !item.specItem) return;
      const uri = buildSpecUri(item.workspaceDir, item.specItem.specPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: true });
    }),

    vscode.commands.registerCommand('syspec.viewDiff', async (item?: SySpecTreeItem) => {
      if (!item?.workspaceDir || !item.specItem) return;
      try {
        const diffEnv = await client.diff(item.workspaceDir, item.specItem.specPath, false);
        if (diffEnv.ok && diffEnv.data?.baseCommit && diffEnv.data?.targetCommit) {
          const left = buildSpecUri(item.workspaceDir, item.specItem.specPath, diffEnv.data.baseCommit);
          const right = buildSpecUri(item.workspaceDir, item.specItem.specPath, diffEnv.data.targetCommit);
          await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            right,
            `${item.specItem.specPath} (${diffEnv.data.baseCommit.slice(0, 8)} ↔ ${diffEnv.data.targetCommit.slice(0, 8)})`
          );
          return;
        }
        output.clear();
        output.appendLine(diffEnv.data?.unifiedDiff || diffEnv.error?.message || '(no diff available)');
        output.show(true);
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.markHead', async (item?: SySpecTreeItem) => {
      if (!item?.workspaceDir || !item.specItem) return;
      const confirm = await vscode.window.showWarningMessage(
        `Mark "${item.specItem.specPath}" aligned with HEAD (--files-mode merge --stage)?`,
        { modal: true },
        'Mark Aligned'
      );
      if (confirm !== 'Mark Aligned') return;
      try {
        const env = await client.mark(item.workspaceDir, item.specItem.specPath, 'HEAD');
        if (!env.ok) {
          vscode.window.showErrorMessage(`Mark failed: ${env.error?.message || 'unknown error'}`);
        } else {
          vscode.window.showInformationMessage(`Marked ${item.specItem.specPath} aligned with HEAD (.syspec.json staged).`);
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.mark', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      const spec = await vscode.window.showInputBox({ prompt: 'Specification path or SHA-256 prefix', placeHolder: 'specs/auth.md' });
      if (!spec) return;
      const commit = await vscode.window.showInputBox({ prompt: 'Code commit SHA or ref', value: 'HEAD' });
      if (!commit) return;
      try {
        const env = await client.mark(cwd, spec, commit);
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Mark failed');
        else {
          vscode.window.showInformationMessage(`Marked ${spec} -> ${commit}`);
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.start', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      const spec = await vscode.window.showInputBox({ prompt: 'Specification path to mark BUILDING', placeHolder: 'specs/auth.md' });
      if (!spec) return;
      const note = await vscode.window.showInputBox({ prompt: 'Optional progress note' });
      try {
        const env = await client.start(cwd, spec, note || undefined);
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Start failed');
        else {
          vscode.window.showInformationMessage(`Started building ${spec} (.syspec.json staged).`);
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.sync', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      const mode = await vscode.window.showQuickPick(['Sync & Prune Merged Proposals', 'Sync Only'], { placeHolder: 'Select sync mode' });
      if (!mode) return;
      try {
        const env = await client.sync(cwd, mode.includes('Prune'));
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Sync failed');
        else {
          vscode.window.showInformationMessage('git-syspec sync completed.');
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.prune', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      try {
        const env = await client.prune(cwd);
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Prune failed');
        else {
          vscode.window.showInformationMessage('Pruned merged local proposal artifacts.');
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.proposeUpdate', async (item?: SySpecTreeItem) => {
      const cwd = item?.workspaceDir || (await pickWorkspaceDir());
      if (!cwd) return;
      const spec = item?.specItem?.specPath || (await vscode.window.showInputBox({ prompt: 'Specification path' }));
      if (!spec) return;
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Select Updated Spec File' });
      if (!picked || !picked[0]) return;
      const msg = await vscode.window.showInputBox({ prompt: 'Proposal commit message', value: `docs: update ${spec}` });
      try {
        const args = ['propose', '--spec', spec, '--content-file', picked[0].fsPath];
        if (msg) args.push('--message', msg);
        const env = await client.run(cwd, args);
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Propose failed');
        else {
          vscode.window.showInformationMessage(`Created proposal for ${spec}.`);
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.doctor', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      try {
        const env = await client.doctor(cwd, false);
        output.clear();
        output.appendLine(`git-syspec doctor — ${env.data?.healthy ? 'HEALTHY' : 'ISSUES DETECTED'}`);
        output.appendLine('');
        for (const c of env.data?.checks || []) {
          output.appendLine(`[${c.status.toUpperCase()}] ${c.name}: ${c.message}`);
          if (c.remediation) output.appendLine(`       fix: ${c.remediation}`);
        }
        output.show(true);
      } catch (err) {
        await handleBinaryError(err);
      }
    }),

    vscode.commands.registerCommand('syspec.initWizard', async () => {
      const cwd = await pickWorkspaceDir();
      if (!cwd) return;
      const mode = await vscode.window.showQuickPick(['embedded', 'remote'], { placeHolder: 'Select specs repository mode' });
      if (!mode) return;
      const args = ['init', '--mode', mode];
      if (mode === 'remote') {
        const url = await vscode.window.showInputBox({ prompt: 'Remote specs-repo URL (no credentials)', placeHolder: 'https://github.com/org/specs.git' });
        if (!url) return;
        const ref = await vscode.window.showInputBox({ prompt: 'Pinned branch or tag', value: 'main' });
        args.push('--remote', url, '--ref', ref || 'main');
      } else {
        const dir = await vscode.window.showInputBox({ prompt: 'Embedded specs directory', value: '.specs' });
        args.push('--embedded-dir', dir || '.specs');
      }
      const specGlob = await vscode.window.showInputBox({ prompt: 'Spec roots (glob or path, leave empty for all files)', value: 'specs/**/*.md' });
      if (specGlob) args.push('--specs', specGlob);
      const presets = await vscode.window.showQuickPick(['aaif', 'claude', 'copilot', 'cursor', 'windsurf', 'all'], {
        canPickMany: true,
        placeHolder: 'Select agent instruction presets (optional)'
      });
      if (presets && presets.length > 0) {
        args.push('--agent-preset', presets.join(','));
      }
      try {
        const env = await client.run(cwd, args);
        if (!env.ok) vscode.window.showErrorMessage(env.error?.message || 'Init failed');
        else {
          vscode.window.showInformationMessage('git-syspec initialized.');
          await refreshAll(false);
        }
      } catch (err) {
        await handleBinaryError(err);
      }
    })
  );

  // Auto-refresh on .syspec.json or .git/HEAD changes
  const watcher = vscode.workspace.createFileSystemWatcher('**/{.syspec.json,.git/HEAD}');
  const onWatch = () => {
    if (vscode.workspace.getConfiguration('syspec').get<boolean>('autoRefreshOnGitChange', true)) {
      void refreshAll(false);
    }
  };
  watcher.onDidChange(onWatch);
  watcher.onDidCreate(onWatch);
  watcher.onDidDelete(onWatch);
  context.subscriptions.push(watcher);

  void refreshAll(false);
}

export function deactivate(): void {
  // Nothing to clean up
}
