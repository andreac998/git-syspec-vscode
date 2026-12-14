import * as path from 'path';
import * as vscode from 'vscode';
import { DriftReport, OpenProposal, readLocalConfig, SpecDriftItem } from './cli';

const STATUS_PRIORITY: Record<string, number> = {
  SPEC_DRIFT: 1,
  SPEC_REMOVED: 2,
  SPEC_MOVED: 3,
  COMMIT_ORPHANED: 4,
  CASE_MISMATCH: 5,
  FILTER_CHANGED: 6,
  BUILDING: 7,
  UNKNOWN: 8,
  SHALLOW_HISTORY: 9,
  ALIGNED: 10
};

export interface WorkspaceState {
  folder: vscode.WorkspaceFolder;
  initialized: boolean;
  report?: DriftReport;
  error?: string;
}

export class SySpecTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly nodeKind: 'workspace' | 'section' | 'spec' | 'file' | 'proposal' | 'info',
    public readonly workspaceDir?: string,
    public readonly specItem?: SpecDriftItem,
    public readonly proposal?: OpenProposal
  ) {
    super(label, collapsibleState);
  }
}

export class SySpecTreeProvider implements vscode.TreeDataProvider<SySpecTreeItem> {
  private readonly emitter = new vscode.EventEmitter<SySpecTreeItem | undefined>();
  public readonly onDidChangeTreeData = this.emitter.event;
  private states: WorkspaceState[] = [];

  public update(states: WorkspaceState[]): void {
    this.states = states;
    this.emitter.fire(undefined);
  }

  public getTreeItem(element: SySpecTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: SySpecTreeItem): SySpecTreeItem[] {
    if (!element) {
      if (this.states.length === 0) {
        return [new SySpecTreeItem('No open workspace folders', vscode.TreeItemCollapsibleState.None, 'info')];
      }
      if (this.states.length === 1) {
        return this.workspaceSections(this.states[0]);
      }
      return this.states.map((st) => {
        const item = new SySpecTreeItem(
          st.folder.name,
          vscode.TreeItemCollapsibleState.Expanded,
          'workspace',
          st.folder.uri.fsPath
        );
        item.description = st.initialized ? (st.report?.hasBlockingDrift ? 'drifted' : 'aligned') : 'not initialized';
        return item;
      });
    }

    if (element.nodeKind === 'workspace') {
      const st = this.states.find((s) => s.folder.uri.fsPath === element.workspaceDir);
      return st ? this.workspaceSections(st) : [];
    }

    if (element.nodeKind === 'section' && element.workspaceDir) {
      const st = this.states.find((s) => s.folder.uri.fsPath === element.workspaceDir);
      if (!st || !st.report) return [];
      if (element.label === 'Specifications') {
        const sorted = [...st.report.specs].sort((a, b) => {
          const pa = STATUS_PRIORITY[a.status] ?? 50;
          const pb = STATUS_PRIORITY[b.status] ?? 50;
          if (pa !== pb) return pa - pb;
          return a.specPath.localeCompare(b.specPath);
        });
        const cfg = readLocalConfig(st.folder.uri.fsPath);
        return sorted.map((sp) => this.buildSpecItem(st.folder.uri.fsPath, sp, cfg?.mappings?.find((m) => m.specPath === sp.specPath)?.files));
      }
      if (element.label === 'Open Proposals') {
        return st.report.openProposals.map((op) => {
          const item = new SySpecTreeItem(
            op.specPath || op.branch,
            vscode.TreeItemCollapsibleState.None,
            'proposal',
            st.folder.uri.fsPath,
            undefined,
            op
          );
          item.description = `${op.branch} [${op.source}]`;
          item.iconPath = new vscode.ThemeIcon('git-pull-request');
          item.tooltip = `Branch: ${op.branch}\nCommit: ${op.commitSha || '-'}\nSource: ${op.source}`;
          return item;
        });
      }
    }

    if (element.nodeKind === 'spec' && element.workspaceDir && element.specItem) {
      const cfg = readLocalConfig(element.workspaceDir);
      const mapping = cfg?.mappings?.find((m) => m.specPath === element.specItem!.specPath);
      const files = [...(mapping?.files || [])];
      if (files.length === 0) return [];
      return files.map((rel) => {
        const abs = path.join(element.workspaceDir!, ...rel.split('/'));
        const fItem = new SySpecTreeItem(rel, vscode.TreeItemCollapsibleState.None, 'file', element.workspaceDir);
        fItem.resourceUri = vscode.Uri.file(abs);
        fItem.iconPath = vscode.ThemeIcon.File;
        fItem.command = {
          command: 'vscode.open',
          title: 'Open Mapped File',
          arguments: [vscode.Uri.file(abs)]
        };
        return fItem;
      });
    }

    return [];
  }

  private workspaceSections(st: WorkspaceState): SySpecTreeItem[] {
    if (!st.initialized) {
      const item = new SySpecTreeItem('Repository not initialized — run Init Wizard', vscode.TreeItemCollapsibleState.None, 'info');
      item.iconPath = new vscode.ThemeIcon('info');
      item.command = { command: 'syspec.initWizard', title: 'Initialize Repository' };
      return [item];
    }
    if (st.error) {
      const item = new SySpecTreeItem(`Error: ${st.error}`, vscode.TreeItemCollapsibleState.None, 'info');
      item.iconPath = new vscode.ThemeIcon('error');
      return [item];
    }
    const sections: SySpecTreeItem[] = [
      new SySpecTreeItem('Specifications', vscode.TreeItemCollapsibleState.Expanded, 'section', st.folder.uri.fsPath)
    ];
    if (st.report && st.report.openProposals.length > 0) {
      sections.push(
        new SySpecTreeItem('Open Proposals', vscode.TreeItemCollapsibleState.Expanded, 'section', st.folder.uri.fsPath)
      );
    }
    return sections;
  }

  private buildSpecItem(workspaceDir: string, sp: SpecDriftItem, mappedFiles?: string[]): SySpecTreeItem {
    const hasChildren = Boolean(mappedFiles && mappedFiles.length > 0);
    const item = new SySpecTreeItem(
      sp.specPath,
      hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      'spec',
      workspaceDir,
      sp
    );
    item.contextValue = 'syspecSpec';
    item.description = sp.status + (sp.building?.assignee ? ` (${sp.building.assignee})` : '');
    item.iconPath = this.statusIcon(sp.status);
    item.tooltip = new vscode.MarkdownString(
      [
        `**${sp.specPath}** — \`${sp.status}\``,
        `- Expected SHA: \`${sp.expectedSha256?.slice(0, 12) || '-'}\``,
        `- Current SHA: \`${sp.currentSha256?.slice(0, 12) || '-'}\``,
        `- Commit: \`${sp.commitSha?.slice(0, 10) || '-'}\``,
        sp.building?.assignee ? `- Building by: **${sp.building.assignee}** (${sp.building.branch || '-'})` : '',
        sp.signals?.length ? `- Signals: \`${sp.signals.join(', ')}\`` : ''
      ].filter(Boolean).join('\n')
    );

    if (sp.status === 'SPEC_DRIFT') {
      item.command = { command: 'syspec.viewDiff', title: 'View Spec Diff', arguments: [item] };
    } else {
      item.command = { command: 'syspec.viewSpec', title: 'View Spec', arguments: [item] };
    }
    return item;
  }

  private statusIcon(status: string): vscode.ThemeIcon {
    switch (status) {
      case 'ALIGNED':
        return new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'));
      case 'SPEC_DRIFT':
      case 'SPEC_REMOVED':
      case 'COMMIT_ORPHANED':
      case 'CASE_MISMATCH':
        return new vscode.ThemeIcon('warning', new vscode.ThemeColor('testing.iconFailed'));
      case 'BUILDING':
        return new vscode.ThemeIcon('tools', new vscode.ThemeColor('charts.yellow'));
      case 'UNKNOWN':
        return new vscode.ThemeIcon('question', new vscode.ThemeColor('charts.blue'));
      default:
        return new vscode.ThemeIcon('info');
    }
  }
}
