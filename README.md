# Git-SySpec for VS Code & Open VSX

Official editor integration for [`git-syspec`](https://github.com/andreac998/Git-SySpec) — compatible with **VS Code >= 1.85** and **Open VSX** editors (**Cursor**, **Windsurf**, **VSCodium**, **Antigravity**).

## Features

- **Thin-Client Architecture:** Delegates all canonical hashing, locking, and Git operations directly to the `git-syspec` binary via `--json` (`schemaVersion: 1`) with `GIT_TERMINAL_PROMPT=0` and zero stored credentials.
- **Live Status Bar Indicator:** Displays `SySpec: Aligned (N)`, `SySpec: K drifted`, or `SySpec: Not initialized` across multi-root workspaces.
- **SySpec Explorer TreeView:** Inspect `Specifications` (grouped by status: `SPEC_DRIFT`, `BUILDING`, `UNKNOWN`, `ALIGNED`, etc.) with expandable mapped files and `Open Proposals`.
- **Zero-Checkout Preview & Native Diff Editor:** Opens specifications via `syspec-spec://` (`git syspec show`) and compares drifted revisions side-by-side (`git syspec diff`).
- **Guided Commands:** Init Wizard, Check Drift (offline / `--fetch`), Sync (`--prune`), Start Building, Mark Aligned, Prune Proposals, and Doctor diagnostics.
- **Offline `.syspec.json` IntelliSense:** Bundles `schemas/syspec.v1.schema.json` via `contributes.jsonValidation`.

## Development

```bash
npm install
npm test
npm run package
```

## License

MIT License — `Copyright (c) 2026 Andrea Cozzolino`. See [LICENSE](LICENSE).
