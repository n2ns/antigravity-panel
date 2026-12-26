<p align="center">
  <img src="./assets/icon.png" width="80" alt="Antigravity Panel">
</p>

# Antigravity Panel

Check your remaining Antigravity quota, see when it resets and review usage trends without leaving your editor. The panel works with **Antigravity IDE** and the **Antigravity CLI (`agy`) in VS Code**.

[![Open VSX](https://img.shields.io/open-vsx/v/n2ns/antigravity-panel?style=flat&label=Open%20VSX&color=007ec6)](https://open-vsx.org/extension/n2ns/antigravity-panel)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/n2ns/antigravity-panel?style=flat&label=Open%20VSX%20downloads&color=2ea44f)](https://open-vsx.org/extension/n2ns/antigravity-panel)
[![CI](https://img.shields.io/github/actions/workflow/status/n2ns/antigravity-panel/ci.yml?branch=main&style=flat&label=CI)](https://github.com/n2ns/antigravity-panel/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/n2ns/antigravity-panel?style=flat&label=License&color=64748b)](https://github.com/n2ns/antigravity-panel/blob/main/LICENSE)
[![Stars](https://img.shields.io/github/stars/n2ns/antigravity-panel?style=flat&label=Stars&color=e3b341&logo=github)](#-star-history)

[Open VSX](https://open-vsx.org/extension/n2ns/antigravity-panel) · [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=n2ns.antigravity-panel) · [Install a VSIX](#manual-install-from-github-releases) · [Feature guide](docs/FEATURES.md)

## Quick Start

Install **Antigravity Panel** in your editor (VS Code API `^1.104.0`). Click the **Antigravity Panel** icon in the activity bar or run **Antigravity Panel: Open Panel**.

| Editor | Where the panel gets quota data |
| --- | --- |
| Antigravity IDE | Sign in to the IDE. The panel reads its local Language Server. |
| VS Code | Start `agy` in a **new integrated terminal** and sign in. After installing or updating the panel, restart any existing terminal and CLI session so the panel can connect. |

Look for the quota pools in the sidebar. Hover over the status bar item to compare them. **Auto-Accept**, **Restart**, **Reset** and **Allowlist** are available only in Antigravity IDE.

**No data?** Run **Antigravity Panel: Connectivity Diagnostics**, then **Antigravity Panel: Show Logs**.

## Screenshots

![Antigravity Panel in the sidebar, next to the editor and the Agent panel](assets/preview-window.png)

| Quota pools, context window, and usage trends | Quota of each model |
|:---:|:---:|
| ![Quota pools, context window, and usage trends](assets/preview1.png) | ![Quota of each model](assets/preview2.png) |

⭐ If the panel helps you plan around a quota reset, [star Antigravity Panel on GitHub](https://github.com/n2ns/antigravity-panel).

## Key Features

### Smart Quota Monitoring

See how much quota each model pool has left, its official weekly limit, and when it resets. The status bar turns yellow and then red as quota runs low (thresholds are configurable), and hovering it shows every pool at once. [Details →](docs/FEATURES.md#real-time-quota-display)

### Usage Trends

A chart of recent quota consumption by pool, plus your current usage rate and an estimate of how long the remaining quota will last. The chart shows 14 days of local quota history. [Details →](docs/FEATURES.md#usage-history--analytics)

### Conversation Context

See how full the current conversation's context window is. The IDE lets a conversation fill up and then compresses it, which can drop earlier details, so the panel warns you before that point (80% by default) and tells you when a compression happened. [Details →](docs/FEATURES.md#conversation-context-window)

### Credits

Shows your Google One AI subscription credit; Prompt and Flow credit rows can be turned on in settings. [Details →](docs/FEATURES.md#token-credits-tracking)

### Cache Management

Browse, preview, and delete conversation (**Brain**) and **Code Tracker** caches, with confirmation for manual deletion. Optional auto-clean (`tfa.cache.autoClean`, off by default) runs without confirmation when the cache exceeds the configured size threshold. **Clean Cache** shows what it will remove first and always keeps your most recently active tasks. Deleted conversation history and artifacts cannot be recovered. [Details →](docs/FEATURES.md#brain-tasks-management)

### Auto-Accept (Antigravity IDE only)

Accept the agent's file edits without clicking "Accept": while it is on, edits to the file in the active editor are accepted automatically. Off by default; turn it on with the **Auto-Accept** switch in the sidebar footer. Terminal commands are not approved; the IDE has its own [permission settings](https://antigravity.google/docs/permissions/) for them.

> [!WARNING]
> Only use Auto-Accept for tasks you trust. [How it works and what it never approves →](docs/FEATURES.md#-auto-accept-hands-free-mode)

### Commit Message Generator

Generate a commit message for your staged changes with a local LLM (such as Ollama) or Claude, as a workaround when the built-in generator is unavailable. Your staged diff is sent to the endpoint you configure. [Setup →](docs/FEATURES.md#choosing-a-model)

### Service Recovery

In Antigravity IDE, use **Restart**, **Reset** or **Reload** in the sidebar footer if the Agent stops responding. [Details →](docs/FEATURES.md#-service-recovery)

### Quick Configuration Access

Open global Rules and MCP settings from the sidebar footer. In Antigravity IDE you can also open the Browser Allowlist. [Details →](docs/FEATURES.md#one-click-shortcuts)

### Platforms and languages

Windows, macOS, and Linux, in 15 languages: English, 简体中文, 繁體中文, 日本語, Français, Deutsch, Español, Português (Brasil), Bahasa Indonesia, Italiano, 한국어, Русский, Polski, Türkçe, Tiếng Việt. UI labels and technical terms stay in English in every locale.

## Installation

### Install from Extension Marketplace

1. Open **Antigravity IDE** or **VS Code**
2. Press `Ctrl+Shift+X` (Windows/Linux) or `Cmd+Shift+X` (macOS) to open Extensions
3. Search for `Antigravity Panel`
4. Click **Install**

**Or install from web:**
- [Extension Marketplace](https://marketplace.visualstudio.com/items?itemName=n2ns.antigravity-panel)
- [Open VSX Registry](https://open-vsx.org/extension/n2ns/antigravity-panel)

### Manual Install from GitHub Releases

If the marketplace is unavailable or you need a specific version:

1. Download the `.vsix` file from [GitHub Releases](https://github.com/n2ns/antigravity-panel/releases)
2. Open the Extensions view in Antigravity IDE or VS Code
3. Click `⋯` (More Actions) → `Install from VSIX...`
4. Select the downloaded `.vsix` file

For version history and release notes, see the [Changelog](CHANGELOG.md).

## Available Commands

Open Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and search for:

| Command | What it does |
|---------|-------------|
| `Antigravity Panel: Open Panel` | Open the sidebar panel |
| `Antigravity Panel: Refresh Quota` | Manually refresh quota data |
| `Antigravity Panel: Show Cache Size` | Show total cache size notification |
| `Antigravity Panel: Clean Cache` | Show a cleanup plan, then delete it after confirmation; the most recently active tasks are kept (use with caution!) |
| `Antigravity Panel: Open Settings` | Open extension settings |
| `Antigravity Panel: About` | View privacy and safety disclaimer |
| `Antigravity Panel: Restart Agent Service` | Restart Antigravity Agent Service (Antigravity IDE only) |
| `Antigravity Panel: Reset Status` | Reset the status updater (Antigravity IDE only) |
| `Antigravity Panel: Connectivity Diagnostics` | Run connectivity diagnostics |
| `Antigravity Panel: Show Logs` | Open the Output panel log |
| `Antigravity Panel: Toggle Agent Auto-Accept` | Enable/Disable Auto-Accept (Hands-free Mode; Antigravity IDE only) |
| `Antigravity Panel: Generate Commit Message (Local & Claude)` | Generate commit message using Local LLM or Claude |
| `Antigravity Panel: Set Anthropic API Key` | Configure Anthropic API Key |

## Configuration

Open Settings (`Ctrl+,` / `Cmd+,`) in Antigravity IDE and search for `tfa` to customize quota polling, status bar thresholds, the context warning threshold, cache cleaning, Auto-Accept, and the commit message generator.

The complete list of settings with their defaults is in [FEATURES.md](docs/FEATURES.md#-configuration-options).

## Privacy & Safety Disclaimer

**Your data stays under your control.**

Antigravity Panel stores quota history locally in the editor's global state. It does not send usage analytics to the developer. Quota checks and diagnostics use the local Antigravity backend. The panel manages [local caches](docs/FEATURES.md#brain-tasks-management). The optional commit message generator sends staged diffs only to the LLM endpoint you configure, which may be local or external.

**Experimental Feature Notice:**
The *Smart Quota Monitoring* feature relies on internal metrics exposed by the local Antigravity environment. This functionality is experimental and provided "as-is" to help users better understand their personal usage. It is not an official Google product and may be subject to changes in future IDE updates.

See the full [Disclaimer](docs/DISCLAIMER.md). For background on the editor, see [Introducing the Antigravity IDE](https://dev.to/googleai/where-were-going-we-dont-need-chatbots-introducing-the-antigravity-ide-2c3k).

## Contributing

[Support N2NS Lab on GitHub Sponsors](https://github.com/sponsors/n2ns)

We welcome contributions. See [CONTRIBUTING.md](CONTRIBUTING.md) for environment setup, Extension Host debugging, quality checks, packaging, and the PR workflow.

1. **Report bugs**: [Open an issue](https://github.com/n2ns/antigravity-panel/issues)
2. **Suggest features**: [Start a discussion](https://github.com/n2ns/antigravity-panel/discussions)
3. **Submit code**: Fork, code, test, and [open a PR](https://github.com/n2ns/antigravity-panel/pulls)

For major changes, please open an issue first to discuss your ideas.

## Contributors

Special thanks to our community contributors:

*   [**@iskisraell**](https://github.com/iskisraell) - Windows platform stability fixes (v2.5.6).
*   [**@simbaTmotsi**](https://github.com/simbaTmotsi) - Local LLM Commit Message Generator.
*   [**@A-vrice**](https://github.com/A-vrice) - Japanese localization.
*   [**@restinnotes**](https://github.com/restinnotes) - CDP Auto-Accept implementation.
*   [**@AMDphreak**](https://github.com/AMDphreak) - Sidebar title fix, Gemini Flash/Pro grouping, quota reset window alignment with API cycles, and Claude+GPT shared pool display.
*   [**@chonkydonkers**](https://github.com/chonkydonkers) - Display user tier available credits in status bar and sidebar.
*   [**@vincenzofabiano92**](https://github.com/vincenzofabiano92) - Synchronous command registration, connection stability optimization, Italian NLS localization, and server integration test runner (v2.6.0).
*   [**@HH-Tips**](https://github.com/HH-Tips) - Antigravity IDE 2.6.0 backend detection, Gemini 4 Argon quota data, separate 5-hour and weekly quota tracking, and `agy` hub discovery file support.
*   [**@phanuphon**](https://github.com/phanuphon) - `agy` hub discovery file support and Gemini 3.8 Flash, Gemini 4 Hydrogen, Claude 5.5 and Orchestrator (Argon) models.

## More from N2NS Lab

- [PlanSwap](https://github.com/n2ns/plan-swap) — Compare Claude Code and Codex usage and switch accounts. Codex needs a restart. Antigravity switching applies to new CLI sessions only.
- [N2N Nexus](https://github.com/n2ns/n2n-nexus) — Connect AI coding sessions so they can exchange messages and delegate work across machines.

## ⭐ Star History

<a href="https://www.star-history.com/#n2ns/antigravity-panel&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=n2ns/antigravity-panel&amp;type=Date&amp;theme=dark">
    <img src="https://api.star-history.com/svg?repos=n2ns/antigravity-panel&amp;type=Date" alt="Antigravity Panel Star History" width="100%">
  </picture>
</a>

## License

Licensed under the [Apache License, Version 2.0](LICENSE).

*Formerly published as **Toolkit for Antigravity**.*

---

Built by [N2NS Lab](https://n2ns.com).
