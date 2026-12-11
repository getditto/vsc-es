import * as vscode from 'vscode';
import { panelHtml, autoRevealInspectorOnce, webviewMessageHandler } from './webview-utils.js';
import type { SubscriptionStore } from '../storage/SubscriptionStore.js';
import type { DittoManager } from '../ditto/DittoManager.js';
import type { StoredSubscription } from '../models/DittoConfig.js';
import { DEFAULT_SUBSCRIPTION_PRIORITY, isSubscriptionPriority } from '../models/subscription-priority.js';
import type { SubIn, SubOut } from '../ipc/messages.js';
import type { Logger } from '../logging/types.js';
import type { InspectorController } from '../inspector/InspectorController.js';
import { randomId } from '../util/id.js';

export class SubscriptionEditorPanel {
  private static current: SubscriptionEditorPanel | undefined;

  static show(
    context: vscode.ExtensionContext,
    subs: SubscriptionStore,
    manager: DittoManager,
    databaseId: string,
    inspector: InspectorController,
    logger: Logger,
    existing?: StoredSubscription,
  ) {
    if (SubscriptionEditorPanel.current) {
      if (SubscriptionEditorPanel.current.databaseId === databaseId) {
        SubscriptionEditorPanel.current.panel.reveal();
        SubscriptionEditorPanel.current.init(databaseId, existing);
        return;
      }
      // Different DB requested — should not normally happen because the
      // lifecycle disposes us before connecting elsewhere. Fall through and replace.
      logger.warn('SubscriptionEditorPanel.show called for a different DB than current; disposing.', {
        currentDb: SubscriptionEditorPanel.current.databaseId, requestedDb: databaseId,
      });
      SubscriptionEditorPanel.current.dispose();
    }
    SubscriptionEditorPanel.current = new SubscriptionEditorPanel(context, subs, manager, databaseId, inspector, logger, existing);
    autoRevealInspectorOnce(context);
  }

  static dispose(): void {
    SubscriptionEditorPanel.current?.dispose();
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private databaseId: string;

  private constructor(
    context: vscode.ExtensionContext,
    private readonly subs: SubscriptionStore,
    private readonly manager: DittoManager,
    databaseId: string,
    inspector: InspectorController,
    private readonly logger: Logger,
    existing?: StoredSubscription,
  ) {
    this.databaseId = databaseId;
    this.panel = vscode.window.createWebviewPanel(
      'dittoSubscriptionEditor',
      existing ? `Edit Subscription — ${existing.name}` : 'New Subscription',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview-ui')]
      }
    );
    const scriptUri = this.panel.webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview-ui', 'subscription.js')
    );
    this.panel.webview.html = panelHtml({
      title: 'Subscription',
      scriptUri,
      cspSource: this.panel.webview.cspSource
    });
    this.panel.webview.onDidReceiveMessage(
      webviewMessageHandler<SubIn>(
        this.logger, 'ext:subscriptionEditor', 'Save subscription failed', (msg) => this.handle(msg),
      ),
      undefined,
      this.disposables,
    );
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);

    this.disposables.push(
      this.panel.onDidChangeViewState(e => {
        if (e.webviewPanel.active) {
          inspector.setActiveFeature({ kind: 'subscriptions', databaseId: this.databaseId });
        }
      })
    );

    setTimeout(() => this.init(databaseId, existing), 50);
  }

  private init(databaseId: string, existing?: StoredSubscription) {
    this.databaseId = databaseId;
    const payload: SubOut = {
      type: 'sub.init',
      id: existing?.id,
      name: existing?.name ?? '',
      query: existing?.query ?? '',
      priority: existing?.priority ?? DEFAULT_SUBSCRIPTION_PRIORITY,
    };
    this.panel.webview.postMessage(payload);
  }

  private async handle(msg: SubIn) {
    if (msg.type === 'sub.cancel') { this.panel.dispose(); return; }
    if (msg.type === 'sub.save') {
      if (!msg.name.trim() || !msg.query.trim()) {
        vscode.window.showErrorMessage('Name and query are required.');
        return;
      }
      const priority = msg.priority === undefined ? DEFAULT_SUBSCRIPTION_PRIORITY : msg.priority;
      if (!isSubscriptionPriority(priority)) {
        vscode.window.showErrorMessage('Choose a valid subscription priority.');
        return;
      }
      const sub: StoredSubscription = {
        id: msg.id ?? randomId(16),
        name: msg.name.trim(),
        query: msg.query.trim(),
        priority,
      };
      await this.subs.save(this.databaseId, sub);

      // If active, replace the live subscription with the saved definition.
      // The CollectionsRepository's live __collections observer picks
      // up any new collection automatically as data syncs in — no
      // manual refresh wiring needed here.
      if (this.manager.getActiveConfigId() === this.databaseId) {
        this.manager.cancelSubscription(sub.id);
        // registerSubscription throws on invalid DQL (SDK `query/invalid`).
        // The save above ALREADY persisted, so don't let that throw escape
        // to the wrapper's "Save subscription failed" — say what actually
        // happened: stored now, live after a fix + reconnect.
        try {
          this.manager.registerSubscription(sub.id, sub.query, priority);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error('Saved subscription but registration failed', { err: message });
          vscode.window.showWarningMessage(
            `Saved subscription "${sub.name}", but it could not start on this connection: ${message}`,
          );
          this.panel.dispose();
          return;
        }
      }
      vscode.window.showInformationMessage(`Saved subscription "${sub.name}".`);
      this.panel.dispose();
    }
  }

  private dispose() {
    SubscriptionEditorPanel.current = undefined;
    while (this.disposables.length) { this.disposables.pop()?.dispose(); }
    this.panel.dispose();
  }
}
