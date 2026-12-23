/**
 * SidebarFooter - Footer component with recovery actions and links (Light DOM)
 */

import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import type { AutoAcceptStatus, VsCodeApi, WindowWithVsCode } from '../types.js';

/** GitHub repository URLs */
const GITHUB_ISSUES_URL = 'https://github.com/n2ns/antigravity-panel/issues';
const GITHUB_HOME_URL = 'https://github.com/n2ns/antigravity-panel';
const GITHUB_DOCS_URL = 'https://github.com/n2ns/antigravity-panel/blob/main/docs/FEATURES.md';

@customElement('sidebar-footer')
export class SidebarFooter extends LitElement {
  @property({ type: Boolean })
  autoAcceptEnabled = false;

  @property({ attribute: false })
  autoAcceptStatus: AutoAcceptStatus | null = null;

  /** 'cli' outside Antigravity: Restart and Reset run antigravity.* commands that do not exist there */
  @property({ attribute: false })
  backend: 'ide' | 'cli' = 'ide';

  @state()
  private _isCollapsed = false;

  // Restore state from cache on connection
  connectedCallback() {
    super.connectedCallback();
    const cachedState = this._vscode?.getState();
    if (cachedState && cachedState.footerCollapsed !== undefined) {
      this._isCollapsed = !!cachedState.footerCollapsed;
    }
  }

  // Light DOM mode
  createRenderRoot() { return this; }

  private get _vscode(): VsCodeApi | undefined {
    return (window as unknown as WindowWithVsCode).vscodeApi;
  }

  private get _t() {
    return (window as unknown as WindowWithVsCode).__TRANSLATIONS__ || {};
  }

  private _postMessage(type: string): void {
    this._vscode?.postMessage({ type });
  }

  private _toggleAutoAccept(e: Event): void {
    // The host owns this state: keep the DOM unchanged and let the next
    // host update drive the checkbox.
    e.preventDefault();
    this._vscode?.postMessage({ type: 'toggleAutoAccept' });
  }

  private _toggleCollapse(): void {
    this._isCollapsed = !this._isCollapsed;
    // Persist state in VS Code webview state
    const currentState = this._vscode?.getState() || {};
    this._vscode?.setState({
      ...currentState,
      footerCollapsed: this._isCollapsed
    });
  }

  private _openUrl(url: string): void {
    this._vscode?.postMessage({ type: 'openUrl', path: url });
  }

  /** Observed Auto-Accept state, shown only once it is known */
  private _renderAutoAcceptStatus() {
    const status = this.autoAcceptStatus;
    if (!this.autoAcceptEnabled || !status?.running || status.commandCount === null) return nothing;
    const t = this._t;

    const commandText = status.commandCount === 0 ? (t.acceptCommandsNone || 'IDE accept commands: none registered')
      : (t.acceptCommandsAvailable || 'IDE accept commands: {0} available').replace('{0}', String(status.commandCount));

    return html`
      <div class="action-row auto-accept-status">
        <div class="aa-status-line ${status.commandCount ? 'ok' : 'warn'}">
          <i class="codicon codicon-${status.commandCount ? 'pass' : 'warning'}"></i>
          <span>${commandText}</span>
        </div>
      </div>
    `;
  }

  protected render() {
    // Outside Antigravity, Auto-Accept has nothing to act on (its accept commands exist only in Antigravity), and
    // browserAllowlist.txt is read by the Antigravity IDE browser, not by the agy CLI.
    // The Auto-Accept row is the collapse header, so without it the footer stays expanded.
    const cli = this.backend === 'cli';
    const collapsed = !cli && this._isCollapsed;
    // With Allowlist, Restart and Reset hidden, Reload joins Rules and MCP in a single row
    const reloadButton = html`
              <button class="action-btn primary" 
                      @click=${() => this._postMessage('reloadWindow')} 
                      data-tooltip="${this._t.reloadWindowTooltip || 'Reload the entire window'}">
                <i class="codicon codicon-window"></i>
                <span>Reload</span>
              </button>`;
    return html`
      <!-- Main Action Card -->
      <div class="action-card ${collapsed ? 'collapsed' : ''}">
        ${cli ? nothing : html`
        <!-- Auto-Accept Toggle Row (Sticky Header for collapse) -->
        <div class="action-row auto-accept-row clickable" 
             @click=${this._toggleCollapse}
             data-tooltip="${this._t.autoAcceptTooltip || 'Hands-free Mode: Automatically accept the agent\'s edits to the file in the active editor'}">
          <span class="action-label">
            <i class="codicon codicon-rocket"></i>
            ${this._t.autoAcceptLabel || 'Auto-Accept'}
          </span>
          <div class="action-controls">
            <label class="toggle-switch" @click=${(e: Event) => e.stopPropagation()}>
              <input type="checkbox" .checked=${live(this.autoAcceptEnabled)} @click=${(e: Event) => this._toggleAutoAccept(e)}>
              <span class="toggle-slider"></span>
            </label>
            <i class="codicon codicon-chevron-${this._isCollapsed ? 'down' : 'up'} collapse-icon"></i>
          </div>
        </div>

        ${this._renderAutoAcceptStatus()}
        `}

        <div class="collapsible-wrapper ${collapsed ? 'collapsed' : ''}">
          <div class="collapsible-content">
            <!-- Quick Tools -->
            <div class="action-row action-buttons">
              <button class="action-btn primary" @click=${() => this._postMessage('openRules')}>
                <i class="codicon codicon-symbol-ruler"></i>
                <span>${this._t.rules || 'Rules'}</span>
              </button>
              <button class="action-btn primary" @click=${() => this._postMessage('openMcp')}>
                <i class="codicon codicon-plug"></i>
                <span>${this._t.mcp || 'MCP'}</span>
              </button>
              ${cli ? reloadButton : html`
              <button class="action-btn primary" @click=${() => this._postMessage('openBrowserAllowlist')}>
                <i class="codicon codicon-globe"></i>
                <span>${this._t.allowlist || 'Allowlist'}</span>
              </button>
              `}
            </div>

            ${cli ? nothing : html`
            <!-- Recovery Actions -->
            <div class="action-row action-buttons">
              <button class="action-btn primary" 
                      @click=${() => this._postMessage('restartLanguageServer')} 
                      data-tooltip="${this._t.restartServiceTooltip || 'Restart the background Agent language server'}">
                <i class="codicon codicon-sync"></i>
                <span>Restart</span>
              </button>
              <button class="action-btn primary" 
                      @click=${() => this._postMessage('restartUserStatusUpdater')} 
                      data-tooltip="${this._t.resetStatusTooltip || 'Reset user subscription and quota refresh status'}">
                <i class="codicon codicon-refresh"></i>
                <span>Reset</span>
              </button>
              ${reloadButton}
            </div>
            `}
          </div>
        </div>
      </div>

      <div class="collapsible-wrapper ${collapsed ? 'collapsed' : ''}">
        <div class="collapsible-content">
          <!-- External Links (outside card) -->
          <div class="footer-links">
            <button class="link-btn" @click=${() => this._openUrl(GITHUB_DOCS_URL)}>
              <i class="codicon codicon-book"></i>
              <span>${this._t.docs || 'Docs'}</span>
            </button>
            <button class="link-btn" @click=${() => this._openUrl(GITHUB_ISSUES_URL)}>
              <i class="codicon codicon-bug"></i>
              <span>${this._t.reportIssue || 'Feedback'}</span>
            </button>
            <button class="link-btn" @click=${() => this._openUrl(GITHUB_HOME_URL)}>
              <i class="codicon codicon-star-full" style="color: #e3b341;"></i>
              <span>${this._t.giveStar || 'Star'}</span>
            </button>
          </div>

          <div class="sidebar-meta-container">
            <div class="sidebar-tagline">For Antigravity. By Antigravity.</div>
            ${(window as unknown as WindowWithVsCode).__VERSION__ ? html`
              <div class="sidebar-version">v${(window as unknown as WindowWithVsCode).__VERSION__}</div>
            ` : nothing}
          </div>
        </div>
      </div>
    `;
  }
}

