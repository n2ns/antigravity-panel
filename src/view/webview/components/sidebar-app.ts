/**
 * SidebarApp - Main sidebar application component (Light DOM)
 */

import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import type {
  QuotaDisplayItem,
  UsageChartData,
  WeeklyUsageData,
  FolderItem,
  TreeSectionState,
  WebviewStateUpdate,
  VsCodeApi,
  WindowWithVsCode,
  UserInfoData,
  TokenUsageData,
  ConnectionStatus,
  AutoAcceptStatus,
  ContextViewData
} from '../types.js';

import './quota-dashboard.js';
import './usage-chart.js';
import './weekly-usage.js';
import './context-card.js';

// Extend Window interface to include __TRANSLATIONS__
declare global {
  interface Window {
    __TRANSLATIONS__?: {
      restartService?: string;
      reloadWindow?: string;
      [key: string]: string | undefined;
    };
  }
}
import './folder-tree.js';
import './credits-bar.js';
import './user-info-card.js';
import './sidebar-footer.js';
import { TooltipManager } from '../utils/tooltip-manager.js';

declare const acquireVsCodeApi: () => VsCodeApi;

@customElement('sidebar-app')
export class SidebarApp extends LitElement {
  @state()
  private _quotas: QuotaDisplayItem[] | null = null;

  @state()
  private _chartData: UsageChartData | null = null;

  @state()
  private _weekly: WeeklyUsageData | null = null;

  @state()
  private _context: ContextViewData | null = null;

  @state()
  private _tasks: TreeSectionState = {
    stats: 'Loading...',
    collapsed: true,
    folders: [],
    loading: true
  };

  @state()
  private _contexts: TreeSectionState = {
    stats: 'Loading...',
    collapsed: true,
    folders: [],
    loading: true
  };

  @state()
  private _gaugeStyle: string = 'semi-arc';

  @state()
  private _user: UserInfoData | null = null;

  @state()
  private _tokenUsage: TokenUsageData | null = null;

  @state()
  private _showUserInfoCard: boolean = true;

  @state()
  private _showCreditsCard: boolean = false;

  @state()
  private _cache: WebviewStateUpdate['cache'] | null = null;

  @state()
  private _autoAcceptEnabled: boolean = false;

  @state()
  private _autoAcceptStatus: AutoAcceptStatus | null = null;

  @state()
  private _connectionStatus: ConnectionStatus = 'detecting';

  @state()
  private _failureReason: 'no_process' | 'no_port' | 'auth_failed' | 'workspace_mismatch' | null = null;

  @state()
  private _backend: 'ide' | 'cli' = 'ide';

  @state()
  private _uiScale: number = 1.0;



  private _vscode = acquireVsCodeApi();

  // Light DOM mode
  createRenderRoot() { return this; }

  private _tooltipManager: TooltipManager | null = null;

  connectedCallback(): void {
    super.connectedCallback();

    // Expose vscode API for child components
    (window as unknown as WindowWithVsCode).vscodeApi = this._vscode;

    // Restore state from cache (instant startup)
    const cachedState = this._vscode.getState();
    if (cachedState?.payload) {
      this._applyState(cachedState.payload);
    }

    // Listen to Extension messages
    window.addEventListener('message', this._handleMessage);

    // Listen to child component events (bubbles in Light DOM mode)
    this.addEventListener('folder-toggle', this._handleFolderToggle as EventListener);
    this.addEventListener('folder-delete', this._handleFolderDelete as EventListener);
    this.addEventListener('file-click', this._handleFileClick as EventListener);
    this.addEventListener('file-delete', this._handleFileDelete as EventListener);

    // Notify Extension that frontend is ready
    this._vscode.postMessage({ type: 'webviewReady' });

    // Make host flex layout to support footer alignment at bottom
    this.style.display = 'flex';
    this.style.flexDirection = 'column';
    this.style.height = '100vh';

    // Setup ResizeObserver to track panel width for tooltip sizing
    this._setupResizeObserver();
  }

  private _resizeObserver: ResizeObserver | null = null;

  private _syncPanelWidth(): void {
    if (typeof document === 'undefined' || !document.body) return;
    const width = document.body.clientWidth;

    // Update button layout (single column check)
    const actionButtons = this.querySelectorAll('.action-buttons');
    actionButtons.forEach(btn => {
      if (width < 220) {
        btn.classList.add('single-column');
      } else {
        btn.classList.remove('single-column');
      }
    });
  }

  private _setupResizeObserver(): void {
    // 1. Monitor Panel Width for Layout
    this._syncPanelWidth();
    this._resizeObserver = new ResizeObserver(() => this._syncPanelWidth());
    this._resizeObserver.observe(document.body);

    // 2. Initialize Global Tooltip Manager
    this._tooltipManager = new TooltipManager();
  }

  protected updated(changedProperties: Map<PropertyKey, unknown>): void {
    super.updated(changedProperties);
    this._syncPanelWidth();
    const footer = this.querySelector('sidebar-footer') as (Element & { updateComplete?: Promise<unknown> }) | null;
    if (footer?.updateComplete) {
      void footer.updateComplete.then(() => {
        if (this.isConnected) {
          this._syncPanelWidth();
        }
      });
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('message', this._handleMessage);

    // Clean up ResizeObserver
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this._tooltipManager?.dispose();
    this._tooltipManager = null;
  }

  private _handleMessage = (event: MessageEvent): void => {
    const msg = event.data;
    if (msg.type === 'update' && msg.payload) {
      this._applyState(msg.payload);
      const currentState = this._vscode.getState() || {};
      this._vscode.setState({
        ...currentState,
        payload: msg.payload
      });
    }
  };

  private _applyState(state: WebviewStateUpdate): void {
    if (state.quotas) {
      this._quotas = state.quotas;
    }
    if (state.context !== undefined) {
      this._context = state.context;
    }
    if (state.weekly !== undefined) {
      this._weekly = state.weekly;
    }
    if (state.chart) {
      this._chartData = state.chart;
    }
    if (state.cache) {
      this._cache = state.cache;
    }
    if (state.tasks) {
      // Adapter: Backend (expanded) -> Frontend (collapsed)
      const folders = state.tasks.folders || [];
      this._tasks = {
        stats: this._cache?.formattedBrain || `${folders.length} Tasks`,
        collapsed: !state.tasks.expanded, // Invert logic
        folders,
        loading: false
      };
      this._reconcileSelectedFile('tasks', folders);
    }
    if (state.contexts) {
      // Adapter: Backend (expanded) -> Frontend (collapsed)
      const folders = state.contexts.folders || [];
      this._contexts = {
        stats: this._cache?.formattedConversations || `${folders.length} Projects`,
        collapsed: !state.contexts.expanded, // Invert logic
        folders,
        loading: false
      };
      this._reconcileSelectedFile('contexts', folders);
    }
    if (state.gaugeStyle) {
      this._gaugeStyle = state.gaugeStyle;
    }
    if (state.user !== undefined) {
      this._user = state.user;
    }
    if (state.tokenUsage !== undefined) {
      this._tokenUsage = state.tokenUsage;
    }
    if (state.showUserInfoCard !== undefined) {
      this._showUserInfoCard = state.showUserInfoCard;
    }
    if (state.showCreditsCard !== undefined) {
      this._showCreditsCard = state.showCreditsCard;
    }
    if (state.autoAcceptEnabled !== undefined) {
      this._autoAcceptEnabled = state.autoAcceptEnabled;
    }
    if (state.autoAcceptStatus !== undefined) {
      this._autoAcceptStatus = state.autoAcceptStatus;
    }
    if (state.connectionStatus) {
      this._connectionStatus = state.connectionStatus;
    }
    if (state.failureReason !== undefined) {
      this._failureReason = state.failureReason;
    }
    if (state.backend !== undefined) {
      this._backend = state.backend;
    }
    if (state.uiScale !== undefined) {
      this._uiScale = state.uiScale;
      document.documentElement.style.setProperty('--antigravity-font-scale', this._uiScale.toString());
    }

  }

  // ==================== Event Handlers (Light DOM simplified) ====================

  private _findTreeTitle(e: Event): string {
    // In Light DOM mode, directly find parent element
    const target = e.target as HTMLElement;
    const tree = target.closest('folder-tree');
    return tree?.getAttribute('title') || '';
  }

  private _handleFolderToggle = (e: CustomEvent<{ folderId: string }>): void => {
    const title = this._findTreeTitle(e);

    if (title === 'Brain') {
      this._vscode.postMessage({ type: 'toggleTask', taskId: e.detail.folderId });
    } else {
      this._vscode.postMessage({ type: 'toggleContext', contextId: e.detail.folderId });
    }
  };

  private _handleFolderDelete = (e: CustomEvent<{ folderId: string }>): void => {
    const title = this._findTreeTitle(e);

    if (title === 'Brain') {
      this._vscode.postMessage({ type: 'deleteTask', taskId: e.detail.folderId });
    } else {
      this._vscode.postMessage({ type: 'deleteContext', contextId: e.detail.folderId });
    }
  };

  @state()
  private _selectedFilePath: string | null = null;

  private _selectedFileFolder: { section: 'tasks' | 'contexts'; folderId: string } | null = null;

  private _reconcileSelectedFile(section: 'tasks' | 'contexts', folders: FolderItem[]): void {
    if (!this._selectedFilePath || !this._selectedFileFolder || this._selectedFileFolder.section !== section) {
      return;
    }
    const folder = folders.find(f => f.id === this._selectedFileFolder!.folderId);
    if (!folder || (folder.expanded && !folder.files.some(file => file.path === this._selectedFilePath))) {
      this._selectedFilePath = null;
      this._selectedFileFolder = null;
    }
  }

  private _handleFileClick = (e: CustomEvent<{ path: string }>): void => {
    this._vscode.postMessage({ type: 'openFile', path: e.detail.path });
    this._selectedFilePath = e.detail.path;
    const taskFolder = this._tasks.folders.find(f => f.files.some(file => file.path === e.detail.path));
    if (taskFolder) {
      this._selectedFileFolder = { section: 'tasks', folderId: taskFolder.id };
      return;
    }
    const ctxFolder = this._contexts.folders.find(f => f.files.some(file => file.path === e.detail.path));
    this._selectedFileFolder = ctxFolder ? { section: 'contexts', folderId: ctxFolder.id } : null;
  };

  private _handleFileDelete = (e: CustomEvent<{ path: string }>): void => {
    this._vscode.postMessage({ type: 'deleteFile', path: e.detail.path });
  };

  private _onToggleTasks(): void {
    this._vscode.postMessage({ type: 'toggleTasks' });
  }

  private _onToggleContexts(): void {
    this._vscode.postMessage({ type: 'toggleProjects' });
  }



  // ==================== Render ====================

  protected render() {
    const t = window.__TRANSLATIONS__;
    return html`
      <div style="flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; scrollbar-gutter: stable;">
        ${this._connectionStatus === 'detecting' ? html`
          <div class="connection-hint">
            <span class="codicon codicon-loading codicon-modifier-spin"></span>
            <span>${this._backend === 'cli'
              ? (t?.connectingCli || 'Connecting to agy CLI...')
              : (t?.connectingService || 'Connecting to Antigravity service...')}</span>
          </div>
        ` : nothing}
        ${this._connectionStatus === 'failed' ? html`
          <div class="connection-hint">
            <span class="codicon codicon-warning"></span>
            <span>
              ${this._backend === 'cli' && (this._failureReason === 'no_process' || this._failureReason === 'workspace_mismatch') ? html`
                ${t?.cliSessionNotFound || 'No agy CLI session found. Start agy in a terminal opened in this window.'}
              ` : this._backend === 'cli' && this._failureReason === 'auth_failed' ? html`
                ${t?.cliAuthFailed || "Authentication failed. Ensure you're signed in to the agy CLI."}
              ` : this._failureReason === 'no_process' ? html`
                ${t?.ideServerNotRunning || 'Antigravity IDE language server not running. Ensure Antigravity IDE is active.'}
              ` : this._failureReason === 'workspace_mismatch' ? html`
                ${t?.workspaceMismatchHint || 'Wrong workspace detected. Reopen folder matching the Antigravity instance.'}
              ` : this._failureReason === 'auth_failed' ? html`
                ${t?.ideAuthFailed || "Authentication failed. Ensure you're logged into Antigravity IDE."}
              ` : this._failureReason === 'no_port' ? html`
                ${t?.portInaccessibleHint || 'Language server found but port inaccessible.'}
              ` : html`
                ${t?.localServiceNotDetected || 'Local service not detected.'}
              `}
              ${t?.tryPrefix || 'Try'}
              <a @click=${() => this._vscode.postMessage({ type: 'runDiagnostics' })}>${t?.runDiagnostics || 'Run Diagnostics'}</a>${this._backend === 'cli' ? ` ${t?.orConnector || 'or'} ` : html`,
              <a @click=${() => this._vscode.postMessage({ type: 'restartLanguageServer' })}>${t?.restartService || 'Restart Service'}</a>, ${t?.orConnector || 'or'} `}
              <a @click=${() => this._vscode.postMessage({ type: 'reloadWindow' })}>${t?.reloadWindow || 'Reload Window'}</a>.
            </span>
          </div>
        ` : nothing}
        <quota-dashboard 
          .quotas=${this._quotas} 
          .gaugeStyle=${this._gaugeStyle}
        ></quota-dashboard>

        <context-card .data=${this._context}></context-card>

        <usage-chart .data=${this._chartData}></usage-chart>

        <weekly-usage .data=${this._weekly}></weekly-usage>

        <credits-bar
          .tokenUsage=${this._tokenUsage}
          .showPromptFlowCredits=${this._showCreditsCard}
        ></credits-bar>
        
        ${this._showUserInfoCard ? html`
          <user-info-card
            .user=${this._user}
          ></user-info-card>
        ` : nothing}
        
        <folder-tree
          title="${(window as unknown as WindowWithVsCode).__TRANSLATIONS__?.brain || 'Brain'}"
          .stats=${this._tasks.stats}
          ?collapsed=${this._tasks.collapsed}
          ?loading=${this._tasks.loading}
          .folders=${this._tasks.folders}
          .selectedPath=${this._selectedFilePath}
          emptyText="${(window as unknown as WindowWithVsCode).__TRANSLATIONS__?.noTasksFound || 'No tasks found'}"
          @toggle=${this._onToggleTasks}
        ></folder-tree>
        
        <folder-tree
          title="${(window as unknown as WindowWithVsCode).__TRANSLATIONS__?.codeTracker || 'Code Tracker'}"
          .stats=${this._contexts.stats}
          ?collapsed=${this._contexts.collapsed}
          ?loading=${this._contexts.loading}
          .folders=${this._contexts.folders}
          .selectedPath=${this._selectedFilePath}
          defaultSort="size"
          emptyText="${(window as unknown as WindowWithVsCode).__TRANSLATIONS__?.noCacheFound || 'No code context cache'}"
          @toggle=${this._onToggleContexts}
        ></folder-tree>

      </div>

      <sidebar-footer 
        .autoAcceptEnabled=${this._autoAcceptEnabled}
        .autoAcceptStatus=${this._autoAcceptStatus}
        .backend=${this._backend}
        style="flex-shrink: 0; position: relative; z-index: 10;"
      ></sidebar-footer>

    `;
  }
}
