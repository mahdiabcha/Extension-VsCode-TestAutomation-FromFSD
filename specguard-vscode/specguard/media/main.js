(function () {
  const vscode = acquireVsCodeApi();
  const el = (id) => document.getElementById(id);

  const setHidden = (node, hidden) => {
    if (!node) return;
    node.classList.toggle("hidden", !!hidden);
  };

  const setDisabled = (node, disabled) => {
    if (!node) return;
    node.disabled = !!disabled;
  };

  // Buttons
  el("refreshBtn")?.addEventListener("click", () => vscode.postMessage({ type: "refresh" }));

  el("baselineBtn")?.addEventListener("click", () => vscode.postMessage({ type: "runBaseline" }));
  el("driftBtn")?.addEventListener("click", () => vscode.postMessage({ type: "runDrift" }));
  el("rerunBtn")?.addEventListener("click", () => vscode.postMessage({ type: "runRerun" }));

  // Open actions
  el("openTestsBtn1")?.addEventListener("click", () => vscode.postMessage({ type: "openTests" }));
  el("openTestsBtn2")?.addEventListener("click", () => vscode.postMessage({ type: "openTests" }));

  el("openReportBtn1")?.addEventListener("click", () => vscode.postMessage({ type: "openReport" }));
  el("openReportBtn3")?.addEventListener("click", () => vscode.postMessage({ type: "openReport" }));

  el("openDriftBtn2")?.addEventListener("click", () => vscode.postMessage({ type: "openDrift" }));

  // UI nodes
  const workspaceEl = el("workspace");
  const updatedEl = el("updated");

  const reportEl = el("report");
  const driftEl = el("drift");

  const step3 = el("step3");

  const s1Status = el("s1Status");
  const s2Status = el("s2Status");
  const s3Status = el("s3Status");

  const driftBtn = el("driftBtn");
  const baselineBtn = el("baselineBtn");

  const openTestsBtn1 = el("openTestsBtn1");
  const openReportBtn1 = el("openReportBtn1");

  const openTestsBtn2 = el("openTestsBtn2");
  const openDriftBtn2 = el("openDriftBtn2");

  const openReportBtn3 = el("openReportBtn3");

  function setPill(pill, text, tone) {
    if (!pill) return;
    pill.textContent = text;
    pill.className = `pill ${tone || "neutral"}`;
  }

  function looksLikePass(report) {
    return (
      report.includes("PASS") ||
      report.match(/\b\d+\s+passed\b/i)
    );
  }

  function looksLikeFail(report) {
    return (
      report.includes("FAIL") ||
      report.match(/\b\d+\s+failed\b/i) ||
      report.toLowerCase().includes("failures")
    );
  }

  function shorten(text, maxChars = 4000) {
    if (!text) return "";
    if (text.length <= maxChars) return text;
    return text.slice(0, maxChars) + "\n\n…(truncated)";
  }

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || msg.type !== "state") return;

    const state = msg.state || {};
    const report = state.reportMd || "";
    const drift = state.driftMd || "";

    workspaceEl.textContent = state.workspacePath ? `Workspace: ${state.workspacePath}` : "Workspace: (none)";
    updatedEl.textContent = `Updated: ${state.lastUpdatedIso || ""}`;

    const baselineDone = !!state.hasContract && !!state.hasReport;
    const driftDone = baselineDone && !!state.hasDrift;

    // Step 1 status + actions
    if (!baselineDone) {
      setPill(s1Status, "À faire", "neutral");
      setHidden(openTestsBtn1, true);
      setHidden(openReportBtn1, true);
    } else {
      // Determine PASS/FAIL from report
      if (looksLikeFail(report)) setPill(s1Status, "FAIL", "fail");
      else if (looksLikePass(report)) setPill(s1Status, "PASS", "ok");
      else setPill(s1Status, "OK", "ok");

      setHidden(openTestsBtn1, false);
      setHidden(openReportBtn1, false);
    }

    // Step 2 gated by baseline
    if (!baselineDone) {
      setPill(s2Status, "Bloqué", "neutral");
      setDisabled(driftBtn, true);
      setHidden(openTestsBtn2, true);
      setHidden(openDriftBtn2, true);
    } else if (!driftDone) {
      setPill(s2Status, "À faire", "neutral");
      setDisabled(driftBtn, false);
      setHidden(openTestsBtn2, true);
      setHidden(openDriftBtn2, true);
    } else {
      setPill(s2Status, "Terminé", "ok");
      setDisabled(driftBtn, false);
      setHidden(openTestsBtn2, false);
      setHidden(openDriftBtn2, false);
    }

    // Step 3 visible ONLY after drift done (your requirement)
    setHidden(step3, !driftDone);

    if (driftDone) {
      setPill(s3Status, "Prêt", "ok");
      // Show "report updated" if rerun seems executed (report exists)
      setHidden(openReportBtn3, !state.hasReport);
    } else {
      setHidden(openReportBtn3, true);
    }

    // Preview panels
    reportEl.textContent = state.hasReport ? shorten(report, 6000) : "(no report.md yet)";
    driftEl.textContent = state.hasDrift ? shorten(drift, 6000) : "(no drift_report.md yet)";
  });

  vscode.postMessage({ type: "ready" });
})();
