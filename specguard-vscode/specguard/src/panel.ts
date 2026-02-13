import * as vscode from "vscode";

type PanelState = {
  workspacePath?: string;

  // Artifacts
  hasContract: boolean;
  hasReport: boolean;
  hasDrift: boolean;

  // Content (display)
  reportMd?: string;
  driftMd?: string;

  // Extra UX
  testFiles: string[]; // relative paths
  lastUpdatedIso: string;
};

export class SpecGuardPanel {
  public static currentPanel: SpecGuardPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private disposables: vscode.Disposable[] = [];
  private watchers: vscode.Disposable[] = [];

  public static createOrShow(extensionUri: vscode.Uri) {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (SpecGuardPanel.currentPanel) {
      SpecGuardPanel.currentPanel.panel.reveal(column);
      SpecGuardPanel.currentPanel.postStateToWebview().catch(() => {});
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "specguard.panel",
      "SpecGuard",
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")],
      }
    );

    SpecGuardPanel.currentPanel = new SpecGuardPanel(panel, extensionUri);
  }

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this.panel = panel;
    this.extensionUri = extensionUri;

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.html = this.getHtmlForWebview(this.panel.webview);

    this.panel.webview.onDidReceiveMessage(
      async (msg) => {
        try {
          switch (msg?.type) {
            case "ready":
            case "refresh":
              await this.postStateToWebview();
              break;

            case "runBaseline":
              await vscode.commands.executeCommand("specguard.generateAndRun");
              setTimeout(() => this.postStateToWebview().catch(() => {}), 600);
              break;

            case "runDrift":
              await vscode.commands.executeCommand("specguard.detectDriftAndUpdate");
              setTimeout(() => this.postStateToWebview().catch(() => {}), 600);
              break;

            case "runRerun":
              await vscode.commands.executeCommand("specguard.rerunAndRefresh");
              setTimeout(() => this.postStateToWebview().catch(() => {}), 600);
              break;

            case "openReport":
              await this.openWorkspaceFile("specguard/report.md", true);
              break;

            case "openDrift":
              await this.openWorkspaceFile("specguard/drift_report.md", true);
              break;

            case "openTests":
              await this.openTestsFolder();
              break;

            default:
              break;
          }
        } catch (e: any) {
          const message = e?.message ?? String(e);
          vscode.window.showErrorMessage(`SpecGuard Panel error: ${message}`);
        }
      },
      null,
      this.disposables
    );

    this.setupWatchers();
    this.postStateToWebview().catch(() => {});
  }

  private setupWatchers() {
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];

    const w1 = vscode.workspace.createFileSystemWatcher("**/specguard/report.md");
    const w2 = vscode.workspace.createFileSystemWatcher("**/specguard/drift_report.md");
    const w3 = vscode.workspace.createFileSystemWatcher("**/specguard/test_contract.json");
    const w4 = vscode.workspace.createFileSystemWatcher("**/tests/test_*.py");

    const onChange = () => this.postStateToWebview().catch(() => {});
    for (const w of [w1, w2, w3, w4]) {
      w.onDidChange(onChange, null, this.watchers);
      w.onDidCreate(onChange, null, this.watchers);
      w.onDidDelete(onChange, null, this.watchers);
      this.watchers.push(w);
    }
  }

  private async openWorkspaceFile(relPath: string, previewMarkdown: boolean) {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) {
      vscode.window.showWarningMessage("No workspace folder open.");
      return;
    }
    const uri = vscode.Uri.joinPath(root, relPath);
    try {
      await vscode.window.showTextDocument(uri, { preview: false });
      if (previewMarkdown && relPath.endsWith(".md")) {
        await vscode.commands.executeCommand("markdown.showPreviewToSide", uri);
      }
    } catch {
      vscode.window.showWarningMessage(`File not found: ${relPath}`);
    }
  }

  private async openTestsFolder() {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) {
      vscode.window.showWarningMessage("No workspace folder open.");
      return;
    }
    const testsDir = vscode.Uri.joinPath(root, "tests");
    try {
      // Opens OS file explorer at /tests (good UX)
      await vscode.commands.executeCommand("revealFileInOS", testsDir);
    } catch {
      // Fallback: open first test file if exists
      const files = await vscode.workspace.findFiles("tests/test_*.py", "**/.venv/**", 1);
      if (files.length) {
        await vscode.window.showTextDocument(files[0], { preview: false });
      } else {
        vscode.window.showWarningMessage("No tests folder/files found yet.");
      }
    }
  }

  private async readTextIfExists(uri: vscode.Uri): Promise<string | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return Buffer.from(bytes).toString("utf8");
    } catch {
      return undefined;
    }
  }

  private async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  private async listTestFiles(): Promise<string[]> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) return [];
    const uris = await vscode.workspace.findFiles("tests/test_*.py", "**/.venv/**", 50);
    return uris.map((u) => vscode.workspace.asRelativePath(u, false));
  }

  private async buildState(): Promise<PanelState> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;

    const state: PanelState = {
      workspacePath: root?.fsPath,
      hasContract: false,
      hasReport: false,
      hasDrift: false,
      testFiles: [],
      lastUpdatedIso: new Date().toISOString(),
    };

    if (!root) return state;

    const reportUri = vscode.Uri.joinPath(root, "specguard", "report.md");
    const driftUri = vscode.Uri.joinPath(root, "specguard", "drift_report.md");
    const contractUri = vscode.Uri.joinPath(root, "specguard", "test_contract.json");

    state.hasReport = await this.exists(reportUri);
    state.hasDrift = await this.exists(driftUri);
    state.hasContract = await this.exists(contractUri);

    state.reportMd = (await this.readTextIfExists(reportUri)) ?? "";
    state.driftMd = (await this.readTextIfExists(driftUri)) ?? "";
    state.testFiles = await this.listTestFiles();

    return state;
  }

  private async postStateToWebview() {
    const state = await this.buildState();
    await this.panel.webview.postMessage({ type: "state", state });
  }

  private getHtmlForWebview(webview: vscode.Webview) {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "main.js"));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "styles.css"));
    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none';
                 img-src ${webview.cspSource} https:;
                 style-src ${webview.cspSource} 'unsafe-inline';
                 script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>SpecGuard</title>
</head>
<body>
  <div class="wrap">
    <header class="top">
      <div>
        <div class="title">SpecGuard</div>
        <div class="subtitle">Un assistant guidé : FSD → Tests → Rapport • Drift → Update → Rerun</div>
      </div>
      <button id="refreshBtn" class="btn ghost">Refresh</button>
    </header>

    <section class="card intro">
      <div class="cardTitle">Ce que fait l’extension</div>
      <div class="p">
        <b>SpecGuard</b> lit ton <b>FSD</b>, extrait les scénarios (REQ-xx), génère les <b>tests unitaires pytest</b>,
        exécute les tests et produit un <b>rapport lisible</b>.
        <br/><br/>
        Ensuite, quand tu modifies le FSD, SpecGuard détecte le <b>drift</b> (scénarios ajoutés/modifiés/supprimés),
        régénère uniquement les tests impactés et te donne des <b>recommandations</b> de changements côté code.
      </div>

      <div class="meta">
        <div id="workspace" class="small">Workspace: …</div>
        <div id="updated" class="small">Updated: …</div>
      </div>
    </section>

    <section class="card">
      <div class="cardTitle">Flux d’utilisation (guidé)</div>

      <div class="steps">
        <!-- STEP 1 -->
        <div class="step" id="step1">
          <div class="stepHead">
            <div class="badge">1</div>
            <div>
              <div class="stepTitle">Baseline — générer & exécuter</div>
              <div class="stepDesc">Première fois : génère les tests depuis le FSD, lance pytest, produit report.md.</div>
            </div>
            <div id="s1Status" class="pill neutral">À faire</div>
          </div>

          <div class="stepActions">
            <button id="baselineBtn" class="btn primary">Generate tests & Run (Baseline)</button>
            <button id="openTestsBtn1" class="btn ghost hidden">Voir les tests</button>
            <button id="openReportBtn1" class="btn ghost hidden">Voir le report</button>
          </div>

          <div class="hint" id="s1Hint">
            Conseil : après exécution, regarde <code>tests/</code> et <code>specguard/report.md</code>.
          </div>
        </div>

        <!-- STEP 2 -->
        <div class="step" id="step2">
          <div class="stepHead">
            <div class="badge">2</div>
            <div>
              <div class="stepTitle">Drift — détecter & régénérer</div>
              <div class="stepDesc">Après changement FSD : met à jour les tests impactés + drift_report.md (reco code).</div>
            </div>
            <div id="s2Status" class="pill neutral">Bloqué</div>
          </div>

          <div class="stepActions">
            <button id="driftBtn" class="btn" disabled>Detect Drift & Regenerate impacted tests</button>
            <button id="openTestsBtn2" class="btn ghost hidden">Voir les tests mis à jour</button>
            <button id="openDriftBtn2" class="btn ghost hidden">Voir le drift report</button>
          </div>

          <div class="hint" id="s2Hint">
            Modifie ton FSD, puis clique Drift. Ensuite applique les recommandations côté code.
          </div>
        </div>

        <!-- STEP 3 -->
        <div class="step hidden" id="step3">
          <div class="stepHead">
            <div class="badge">3</div>
            <div>
              <div class="stepTitle">Rerun — valider & mettre à jour</div>
              <div class="stepDesc">Après correction du code : rerun pytest et met à jour report.md.</div>
            </div>
            <div id="s3Status" class="pill neutral">Prêt</div>
          </div>

          <div class="stepActions">
            <button id="rerunBtn" class="btn primary">Rerun & Update report</button>
            <button id="openReportBtn3" class="btn ghost hidden">Voir report updated</button>
          </div>

          <div class="hint" id="s3Hint">
            Une fois PASS, tu peux merger sereinement (quality gate).
          </div>
        </div>
      </div>
    </section>

    <section class="grid">
      <div class="card">
        <div class="cardTitle">Aperçu report.md</div>
        <pre id="report" class="pre">(no report.md yet)</pre>
      </div>

      <div class="card">
        <div class="cardTitle">Aperçu drift_report.md</div>
        <pre id="drift" class="pre">(no drift_report.md yet)</pre>
      </div>
    </section>
  </div>

  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  public dispose() {
    SpecGuardPanel.currentPanel = undefined;
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) d.dispose();
    }
  }
}

function getNonce() {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) text += possible.charAt(Math.floor(Math.random() * possible.length));
  return text;
}
