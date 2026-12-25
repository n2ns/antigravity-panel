# Contributing to Antigravity Panel

Thank you for your interest in contributing to **Antigravity Panel**! Contributions from the community help make this extension robust, secure, and user-friendly.

This guide outlines our development workflow, project architecture, coding standards, and testing procedures. Please review it before submitting a Pull Request.

---

## 🏗️ Project Architecture

The extension follows an **MVVM (Model-View-ViewModel)** pattern. Services in `src/model/` hold the business logic and reach the IDE through injected interfaces rather than importing `vscode`; `AppViewModel` in `src/view-model/` is the single source of truth for application state; `src/view/` hosts the sidebar webview (Lit components), the status bar, and the HTML/CSP builder.

The layer-by-layer description, directory map, build pipeline, connection lifecycle, and test layout are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read it before changing service boundaries or the webview message protocol.

---

## 🛠️ Development & Environment Setup

### Prerequisites
*   **Antigravity IDE**. Development, debugging, and testing for this extension must be done in Antigravity IDE, not generic VS Code.
*   A running local **Antigravity Language Server**. The extension is designed around the local Language Server that Antigravity IDE starts.
*   [Node.js](https://nodejs.org/) 24 or later.
*   `npm` (v10+).

### Quick Start Setup
1.  Fork and clone the repository:
    ```bash
    git clone https://github.com/n2ns/antigravity-panel.git
    cd antigravity-panel
    ```
2.  Install all dependencies:
    ```bash
    npm install
    ```
3.  Launch local compilation in watch mode:
    ```bash
    npm run watch
    ```
    This launches `esbuild.js` in watch mode to automatically compile changes in `src/extension.ts` (Extension backend), webview components (Webview frontend), and CSS styles.

### Testing Inside Antigravity IDE
1.  Open the workspace in **Antigravity IDE**.
2.  Press **`F5`** (or go to the *Run and Debug* panel and select **Run Antigravity Panel (Extension Host)**).
3.  A new **Antigravity IDE Extension Development Host** window will open. In this sandbox environment, the extension will directly connect to your local **Antigravity Language Server** instance. This allows you to verify UI changes with real live quota metrics, token credits, and cache tracking.

---

## 🧪 Testing Requirements

We enforce automated test checks. Ensure that your contributions do not break existing tests and that you write new tests for any added features or bug fixes.

*   **Production typecheck:** Validate extension and Webview TypeScript without emitting build artifacts.
    ```bash
    npm run typecheck
    ```
*   **Localization consistency:** Validate manifest/runtime keys, placeholders, and protected English UI labels across every locale.
    ```bash
    npm run check:l10n
    ```
*   **Unit tests:** Verify core business logic and platform parsing without requiring a live Antigravity Language Server.
    ```bash
    npm test
    ```
*   **Server integration tests:** Run the live Language Server integration subset directly.
    ```bash
    npm run test:server
    ```

> [!IMPORTANT]
> The live Language Server tests are expected to run in Antigravity IDE development environments. If they cannot find a local Antigravity Language Server, the environment is incomplete for full project validation.

> [!IMPORTANT]
> `husky` runs `lint-staged` (ESLint with auto-fix on staged `.ts` files) and `npm test` before every commit. Before opening a Pull Request, run the full set of quality checks listed in [AGENTS.md](AGENTS.md#quality-checks).

---

## 📦 Build & Packaging

To verify the production build directly:

```bash
npm run build
```

To create a local `.vsix` installer (`vscode:prepublish` runs the production build automatically):

```bash
npm run package
```

The package script rebuilds `dist/` before creating the VSIX.

### Release Publishing

Release tags trigger `.github/workflows/publish.yml`; it has no manual trigger. The build job stops when the tag does not match the version in `package.json`, then runs linting, production typechecking, unit tests, live Language Server tests, and packaging once to create one `vsix-package` artifact. The publishing jobs submit that same VSIX to the Visual Studio Marketplace and the verified `n2ns` namespace on Open VSX, while the release job attaches it to GitHub Releases. Keep publishing jobs artifact-based so all three channels receive the same tested bytes.

When one channel fails, the others still publish and the run is marked as failed.

- If the cause is outside the repository (a registry outage, an expired token), rerun the failed jobs. After 7 days the artifact is gone: rerun all jobs instead, which builds the same bytes again. Stores that already have the version are skipped.
- If the cause is in the repository, release a new version. A rerun uses the tagged commit, and a tag that has been published is never moved.

---

## 🎨 Code Style & Standards

We use `eslint` and `typescript` strict mode to maintain code quality.

*   Run the linter manually to check your changes:
    ```bash
    npm run lint
    ```
*   **Formatting Rules:** We enforce standard JavaScript/TypeScript style with strict rules, such as:
    *   No unused imports or variables (except prefixed with `_`).
    *   Minimize `any` types (use type parameters or unknown instead).
    *   Always write comprehensive types for views and messages.

### 🌐 Localization & Translation Policy
The extension ships a manifest and a runtime string file for every supported locale. UI labels and command titles stay in English; tooltips, descriptions, and notifications are localized. New keys go into every `package.nls.*.json` and `l10n/bundle.l10n.*.json` file at the same time, and `npm run check:l10n` enforces this. The rules are defined in [docs/LOCALIZATION_RULES.md](docs/LOCALIZATION_RULES.md).

---

## 📚 Documentation

| File | Audience and responsibility |
|---|---|
| [README.md](README.md) | Users: what it does, installation, quick start, commands |
| [docs/FEATURES.md](docs/FEATURES.md) | Users: full feature behavior and the complete settings table; opened by the sidebar **Docs** button |
| [CHANGELOG.md](CHANGELOG.md) | Version history |
| [TODO.md](TODO.md) | Pending work only |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contributors: environment, debugging, checks, PR workflow |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Maintainers and agents: layers, lifecycle, connection, tests |
| [docs/QUOTA_DATA_MODEL.md](docs/QUOTA_DATA_MODEL.md) | Quota domain model and display logic |
| [docs/DEBUGGING.md](docs/DEBUGGING.md) | Real-server debugging tools |
| [docs/LOCALIZATION_RULES.md](docs/LOCALIZATION_RULES.md) | Localization rules |
| [docs/DISCLAIMER.md](docs/DISCLAIMER.md) | Legal notice shipped in the VSIX |

---

## 🚀 Pull Request (PR) Workflow

1.  **Create a Branch:** Create a branch named `feat/your-feature-name` or `fix/your-fix-name`.
2.  **Make Code Changes:** Keep your commits clean and focused. Use descriptive conventional commits titles (e.g., `feat: ...`, `fix: ...`).
3.  **Run Quality Checks:** Run every command listed in [AGENTS.md](AGENTS.md#quality-checks); all of them must pass.
4.  **Create a Pull Request:**
    *   Push your branch and open a PR against the `main` branch.
    *   Provide a clear summary of your changes and reference any related issues (e.g., `Fixes #123`).
    *   Wait for the maintainers to review and merge your PR.

Thank you for helping us build a better Antigravity Panel!
