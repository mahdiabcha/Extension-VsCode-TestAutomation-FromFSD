import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import { XMLParser } from "fast-xml-parser";
import { exec, type ExecException, type ExecOptionsWithStringEncoding } from "node:child_process";
import { SpecGuardPanel } from "./panel";


// -----------------------------
// Helpers: FS
// -----------------------------
function readText(filePath: string): string {
  return fs.readFileSync(filePath, "utf-8");
}
function writeText(filePath: string, content: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf-8");
}
function exists(filePath: string): boolean {
  return fs.existsSync(filePath);
}

// -----------------------------
// Helpers: commands
// -----------------------------
function runCmd(
  cmd: string,
  cwd: string,
  output: vscode.OutputChannel
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    output.appendLine(`\n$ ${cmd}`);

    const options: ExecOptionsWithStringEncoding = {
      cwd,
      // IMPORTANT: dans certains @types/node, shell n'accepte pas boolean => on met un string
      shell: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
      encoding: "utf8", // garantit stdout/stderr en string
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024, // optionnel: évite les erreurs si beaucoup de sortie
    };

    exec(cmd, options, (error: ExecException | null, stdout: string, stderr: string) => {
      if (stdout) output.appendLine(stdout);
      if (stderr) output.appendLine(stderr);

      const code =
        error ? (typeof error.code === "number" ? error.code : 1) : 0;

      resolve({ code, stdout, stderr });
    });
  });
}
// -----------------------------
// Types
// -----------------------------
type Scenario = {
  id: string;              // REQ-01
  title: string;
  module: "validation" | "auth";
  function: string;        // validate_password, register_user, ...
  rule: string;
  edge_cases: string[];
  priority: "critical" | "normal";
};

type TestContract = {
  version: number;
  generated_at: string;
  scenarios: Scenario[];
};

type Drift = {
  added: Scenario[];
  changed: { before: Scenario; after: Scenario }[];
  removed: Scenario[];
};

type CodeRecommendation = {
  id: string;
  file: string;      // e.g. src/validation.py
  function: string;  // e.g. validate_password
  change: string;    // text
};

// -----------------------------
// Gemini (JSON structured output)
// -----------------------------
function sanitizeJsonText(text: string): string {
  // removes ```json fences if they appear
  return text
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();
}

async function geminiJson<T>(
  ai: { apiKey: string },
  model: string,
  prompt: string,
  jsonSchema: any
): Promise<T> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const r = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": ai.apiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: jsonSchema,
      },
    }),
  });

  if (!r.ok) {
    throw new Error(`Gemini API error ${r.status}: ${await r.text()}`);
  }

  const data: any = await r.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  const raw = sanitizeJsonText(String(text));
  return JSON.parse(raw) as T;
}

// -----------------------------
// Repo indexing (very simple)
// -----------------------------
function listPythonFiles(repoRoot: string, relDir: string): string[] {
  const base = path.join(repoRoot, relDir);
  if (!exists(base)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) walk(p);
      else if (name.endsWith(".py")) out.push(path.relative(repoRoot, p).replace(/\\/g, "/"));
    }
  };
  walk(base);
  return out;
}

function extractFunctionNames(repoRoot: string, relFile: string): string[] {
  const p = path.join(repoRoot, relFile);
  if (!exists(p)) return [];
  const text = readText(p);
  const names: string[] = [];
  const re = /^def\s+([a-zA-Z_]\w*)\s*\(/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) names.push(m[1]);
  return Array.from(new Set(names));
}

// -----------------------------
// Test file management (blocks per REQ)
// -----------------------------
function testFileForModule(moduleName: "validation" | "auth"): string {
  return moduleName === "validation" ? "tests/test_validation.py" : "tests/test_auth.py";
}

function importPathForModule(repoRoot: string, moduleName: "validation" | "auth"): string {
  // Prefer src.<module> if repo follows src/ layout and src is a package
  const srcFile = path.join(repoRoot, "src", `${moduleName}.py`);
  const srcInit = path.join(repoRoot, "src", "__init__.py");
  if (exists(srcFile) && exists(srcInit)) return `src.${moduleName}`;

  // Fallback: module at repo root
  const rootFile = path.join(repoRoot, `${moduleName}.py`);
  if (exists(rootFile)) return moduleName;

  // Default fallback (demo projects)
  return `src.${moduleName}`;
}

function buildTestHeader(importModulePath: string, symbols: string[]): string {
  const uniq = Array.from(new Set(symbols))
    .map(s => String(s || "").trim())
    .filter(Boolean)
    .filter(s => s !== "pytest")
    .sort();

  const importLine = uniq.length ? `from ${importModulePath} import ${uniq.join(", ")}\n` : "";

  return (
    `# SPEC_GUARD_HEADER_BEGIN\n` +
    `# Auto-generated by SpecGuard (Gemini)\n` +
    `# Do not edit inside BEGIN/END blocks unless you know what you're doing.\n\n` +
    `import pytest\n` +
    (importLine ? importLine : "") +
    `\n# SPEC_GUARD_HEADER_END\n\n`
  );
}

function ensureHeader(fileContent: string, header: string): string {
  const begin = "# SPEC_GUARD_HEADER_BEGIN";
  const end = "# SPEC_GUARD_HEADER_END";

  // If marker header exists => replace it
  if (fileContent.includes(begin) && fileContent.includes(end)) {
    const re = new RegExp(`${begin}[\\s\\S]*?${end}\\n?\\n?`, "m");
    return fileContent.replace(re, header);
  }

  // If no markers yet: replace anything before first BEGIN block (old header) with our header
  const idx = fileContent.indexOf("# BEGIN ");
  const rest = idx >= 0 ? fileContent.slice(idx) : fileContent.trimStart();
  return header + rest;
}



function makeBlock(id: string, body: string): string {
  return `# BEGIN ${id}\n${body.trim()}\n# END ${id}\n\n`;
}

function upsertBlock(fileContent: string, id: string, newBody: string): string {
  const re = new RegExp(`# BEGIN ${id}[\\s\\S]*?# END ${id}\\n?`, "m");
  const block = makeBlock(id, newBody);
  if (re.test(fileContent)) {
    return fileContent.replace(re, block.trimEnd());
  }
  return (fileContent.trimEnd() + "\n\n" + block).replace(/\n{3,}/g, "\n\n") + "\n";
}

function deprecateBlock(fileContent: string, id: string): string {
  // Make a safe Python identifier: REQ-05 -> REQ_05
  const safeId = id.replace(/[^A-Za-z0-9_]/g, "_");

  // IMPORTANT: Skip inside a test function (never module-level).
  const deprecatedBody =
    `# DEPRECATED (${id} removed from FSD)\n` +
    `def test_DEPRECATED_${safeId}():\n` +
    `    """[${id}] DEPRECATED: scenario removed from FSD."""\n` +
    `    import pytest\n` +
    `    pytest.skip("Scenario removed from FSD")\n`;

  return upsertBlock(fileContent, id, deprecatedBody);
}


// -----------------------------
// Reporting
// -----------------------------
function parsePytestJUnit(xmlPath: string): { passed: number; failed: number; failures: { name: string; message: string }[] } {
  if (!exists(xmlPath)) return { passed: 0, failed: 0, failures: [] };
  const xml = readText(xmlPath);
  const parser = new XMLParser({ ignoreAttributes: false });
  const data = parser.parse(xml);

  // junit structure differs; handle common cases
  const suite = data.testsuite ?? data.testsuites?.testsuite;
  const tests = Number(suite?.["@_tests"] ?? suite?.tests ?? 0);
  const failuresCount = Number(suite?.["@_failures"] ?? suite?.failures ?? 0);
  const passed = Math.max(0, tests - failuresCount);
  const failed = failuresCount;

  const failures: { name: string; message: string }[] = [];

  const testcases = suite?.testcase
    ? (Array.isArray(suite.testcase) ? suite.testcase : [suite.testcase])
    : [];

  for (const tc of testcases) {
    if (tc.failure) {
      const name = tc["@_name"] ?? tc.name ?? "unknown";
      const msg = typeof tc.failure === "string" ? tc.failure : (tc.failure["@_message"] ?? tc.failure["#text"] ?? "failure");
      failures.push({ name, message: String(msg).slice(0, 400) });
    }
  }

  return { passed, failed, failures };
}

function computeSpecCoverage(contract: TestContract, repoRoot: string): { covered: number; total: number; missing: Scenario[] } {
  const testFiles = listPythonFiles(repoRoot, "tests");
  const allText = testFiles.map(f => readText(path.join(repoRoot, f))).join("\n");
  const coveredIds = new Set<string>();
  const re = /\[?(REQ-\d{2})\]?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(allText))) coveredIds.add(m[1]);

  const total = contract.scenarios.length;
  const missing = contract.scenarios.filter(s => !coveredIds.has(s.id));
  const covered = total - missing.length;
  return { covered, total, missing };
}

function renderReportMd(args: {
  title: string;
  contract: TestContract;
  junit: { passed: number; failed: number; failures: { name: string; message: string }[] };
  coverage: { covered: number; total: number; missing: Scenario[] };
}): string {
  const { title, contract, junit, coverage } = args;

  const pct = coverage.total === 0 ? 0 : Math.round((coverage.covered / coverage.total) * 100);
  const missingLines = coverage.missing.map(s => `- ${s.id}: ${s.title}`).join("\n") || "- (none)";

  const failureLines = junit.failures.length
    ? junit.failures.map(f => `- **${f.name}**: ${f.message}`).join("\n")
    : "- (none)";

  return `# ${title}\n\n` +
    `- Generated at: ${new Date().toISOString()}\n` +
    `- Scenarios: ${coverage.total}\n` +
    `- Tests: passed=${junit.passed}, failed=${junit.failed}\n` +
    `- Spec Coverage: ${coverage.covered}/${coverage.total} (${pct}%)\n\n` +
    `## Missing scenarios\n${missingLines}\n\n` +
    `## Failures\n${failureLines}\n\n`;
}

function renderDriftReportMd(drift: Drift, recommendations: CodeRecommendation[]): string {
  const added = drift.added.map(s => `- ${s.id}: ${s.title}`).join("\n") || "- (none)";
  const changed = drift.changed.map(c => `- ${c.before.id}: **BEFORE** "${c.before.rule}" → **AFTER** "${c.after.rule}"`).join("\n") || "- (none)";
  const removed = drift.removed.map(s => `- ${s.id}: ${s.title}`).join("\n") || "- (none)";

  const recs = recommendations.length
    ? recommendations.map(r => `- ${r.id}: \`${r.file}::${r.function}\` → ${r.change}`).join("\n")
    : "- (none)";

  return `# SpecGuard Drift Report\n\n` +
    `- Generated at: ${new Date().toISOString()}\n\n` +
    `## Drift summary\n\n` +
    `### Added\n${added}\n\n` +
    `### Changed\n${changed}\n\n` +
    `### Removed\n${removed}\n\n` +
    `## Expected code changes (recommendations)\n${recs}\n\n` +
    `✅ Status: Ready to rerun after code update\n`;
}

// -----------------------------
// Prompts + Schemas
// -----------------------------
const MODEL = "gemini-3-flash-preview"; // change if needed

const CONTRACT_SCHEMA = {
  type: "object",
  properties: {
    version: { type: "integer" },
    generated_at: { type: "string" },
    scenarios: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "REQ-xx" },
          title: { type: "string" },
          module: { type: "string", enum: ["validation", "auth"] },
          function: { type: "string" },
          rule: { type: "string" },
          edge_cases: { type: "array", items: { type: "string" } },
          priority: { type: "string", enum: ["critical", "normal"] }
        },
        required: ["id", "title", "module", "function", "rule", "edge_cases", "priority"]
      }
    }
  },
  required: ["version", "generated_at", "scenarios"]
};

const TEST_BLOCKS_SCHEMA = {
  type: "object",
  properties: {
    blocks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          body: { type: "string", description: "Python pytest code ONLY for this scenario (no BEGIN/END markers)" },
          functions_used: { type: "array", items: { type: "string" } }
        },
        required: ["id", "body", "functions_used"]
      }
    }
  },
  required: ["blocks"]
};

const RECOMMENDATIONS_SCHEMA = {
  type: "object",
  properties: {
    recommendations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          file: { type: "string" },
          function: { type: "string" },
          change: { type: "string" }
        },
        required: ["id", "file", "function", "change"]
      }
    }
  },
  required: ["recommendations"]
};

function promptExtractContract(fsd: string, available: any): string {
  return `
You are SpecGuard. Extract scenarios from the FSD into a strict JSON contract.

Rules:
- Keep the same REQ-xx IDs if they exist in the FSD.
- Map each scenario to a module and a function from the available code.
- priority: "critical" for auth/register/login scenarios, otherwise "normal".
- edge_cases must be a list (can be empty).

AVAILABLE CODE:
${JSON.stringify(available, null, 2)}

FSD (markdown):
${fsd}
`.trim();
}


function promptGenerateBlocks(moduleName: string, scenarios: Scenario[], codeContext: string): string {
  return `
You generate ONLY pytest test FUNCTION BODIES for the scenarios below.

CRITICAL RULES (must follow):
1) Return ONLY JSON that matches the schema (no markdown, no explanation).
2) DO NOT write ANY import statements in the test body. (No "import", no "from x import y").
   Assume the file header will import needed symbols.
3) Use ONLY symbols that exist in CODE CONTEXT. Never invent function/class names.
4) Each scenario must produce exactly ONE test function.
5) Test names MUST include the scenario id: test_<something>_REQ_01 (example: test_password_min_length_REQ_01).
6) Use simple asserts only. No fixtures/parametrize unless truly necessary.
7) Edge cases must be additional asserts inside the same test.
8) IMPORTANT: For each block, output "functions_used" = list of imported symbols used in the body
   (functions/classes from the module), e.g. ["validate_password"] or ["UserStore","login"].
9) The output test body must be valid Python.

MODULE: ${moduleName}

CODE CONTEXT (authoritative):
${codeContext}

SCENARIOS (authoritative):
${JSON.stringify(scenarios, null, 2)}

OUTPUT JSON SCHEMA:
{
  "blocks": [
    {
      "id": "REQ-01",
      "body": "def test_...():\\n    ...\\n",
      "functions_used": ["validate_password"]
    }
  ]
}
`.trim();
}


function promptRecommendations(changedAndAdded: Scenario[], repoFileList: string[]): string {
  return `
Given the changed/added scenarios, suggest code changes.

Rules:
- Point to an existing file and function name.
- Keep it short and actionable.
- Return ONLY JSON.

REPO FILES:
${repoFileList.join("\n")}

SCENARIOS:
${JSON.stringify(changedAndAdded, null, 2)}
`.trim();
}

// -----------------------------
// Main commands
// -----------------------------
async function loadAi(context: vscode.ExtensionContext): Promise<{ apiKey: string }> {
  dotenv.config({ path: path.join(context.extensionPath, ".env") });

  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Missing GEMINI_API_KEY. Put it in specguard-vscode/.env");

  return { apiKey: key };
}

function getRepoRoot(): string {
  const wf = vscode.workspace.workspaceFolders?.[0];
  if (!wf) throw new Error("Open the demo-python-app folder in VS Code.");
  return wf.uri.fsPath;
}

function readFsd(repoRoot: string): string {
  const fsdPath = path.join(repoRoot, "FSD.md");
  if (!exists(fsdPath)) throw new Error("FSD.md not found in repo root.");
  return readText(fsdPath);
}

function readCodeContext(repoRoot: string, moduleName: "validation" | "auth"): string {
  const file = moduleName === "validation" ? "src/validation.py" : "src/auth.py";
  const p = path.join(repoRoot, file);
  return exists(p) ? readText(p) : "";
}

function availableCodeIndex(repoRoot: string) {
  const pyFiles = listPythonFiles(repoRoot, "src");
  const index = pyFiles.map(f => ({
    file: f,
    functions: extractFunctionNames(repoRoot, f)
  }));
  return index;
}

function saveContract(repoRoot: string, contract: TestContract) {
  const p = path.join(repoRoot, "specguard/test_contract.json");
  writeText(p, JSON.stringify(contract, null, 2));
}

function loadContract(repoRoot: string): TestContract | null {
  const p = path.join(repoRoot, "specguard/test_contract.json");
  if (!exists(p)) return null;
  return JSON.parse(readText(p)) as TestContract;
}

function computeDrift(oldC: TestContract, newC: TestContract): Drift {
  const oldMap = new Map(oldC.scenarios.map(s => [s.id, s]));
  const newMap = new Map(newC.scenarios.map(s => [s.id, s]));

  const added: Scenario[] = [];
  const removed: Scenario[] = [];
  const changed: { before: Scenario; after: Scenario }[] = [];

  for (const [id, s] of newMap) {
    if (!oldMap.has(id)) added.push(s);
    else {
      const before = oldMap.get(id)!;
      // naive comparison
      if (JSON.stringify(before) !== JSON.stringify(s)) {
        changed.push({ before, after: s });
      }
    }
  }
  for (const [id, s] of oldMap) {
    if (!newMap.has(id)) removed.push(s);
  }

  return { added, changed, removed };
}

async function generateOrUpdateTests(ai: any, repoRoot: string, scenarios: Scenario[], output: vscode.OutputChannel) {
  // group by module
  const byModule: Record<string, Scenario[]> = {};
  for (const s of scenarios) {
    byModule[s.module] ??= [];
    byModule[s.module].push(s);
  }

  for (const moduleNameRaw of Object.keys(byModule)) {
    const moduleName = moduleNameRaw as "validation" | "auth";
    const moduleScenarios = byModule[moduleName];

    const codeContext = readCodeContext(repoRoot, moduleName);

    const resp = await geminiJson<{ blocks: { id: string; body: string; functions_used: string[] }[] }>(
      ai,
      MODEL,
      promptGenerateBlocks(moduleName, moduleScenarios, codeContext),
      TEST_BLOCKS_SCHEMA
    );

    // determine import list
    const functionsToImport = Array.from(new Set(resp.blocks.flatMap(b => b.functions_used))).sort();

    const relTestFile = testFileForModule(moduleName);
    const absTestFile = path.join(repoRoot, relTestFile);

 // Ensure src/ and tests/ are importable packages for "from src.x import y"
const srcInit = path.join(repoRoot, "src", "__init__.py");
if (!exists(srcInit)) writeText(srcInit, "");

const testsInit = path.join(repoRoot, "tests", "__init__.py");
if (!exists(testsInit)) writeText(testsInit, "");

// Read existing file (or empty)
let fileContent = exists(absTestFile) ? readText(absTestFile) : "";

// Compute imports for this test file
const importModulePath = importPathForModule(repoRoot, moduleName);

// 1) from Gemini blocks (best)
const usedFromLLM = resp.blocks.flatMap(b => (b.functions_used ?? []));

// 2) fallback from contract scenario.function (in case LLM forgets)
const usedFromScenarios = byModule[moduleName].map(s => s.function);

// Merge & build header
const symbols = Array.from(new Set([...usedFromLLM, ...usedFromScenarios]));
const header = buildTestHeader(importModulePath, symbols);

// Ensure header is present/updated at the top
fileContent = ensureHeader(fileContent, header);

// Upsert blocks
for (const block of resp.blocks) {
  fileContent = upsertBlock(fileContent, block.id, block.body);
}

writeText(absTestFile, fileContent);
output.appendLine(`✅ Updated ${relTestFile} with ${resp.blocks.length} block(s).`);


    writeText(absTestFile, fileContent);
    output.appendLine(`✅ Updated ${relTestFile} with ${resp.blocks.length} block(s).`);
  }
}

function getVenvPython(repoRoot: string): string {
  // Windows: .venv\Scripts\python.exe
  const win = path.join(repoRoot, ".venv", "Scripts", "python.exe");
  // Linux/macOS: .venv/bin/python
  const nix = path.join(repoRoot, ".venv", "bin", "python");
  return process.platform === "win32" ? win : nix;
}

async function runPipeline(repoRoot: string, output: vscode.OutputChannel) {
  const py = getVenvPython(repoRoot);

  const cmds = [
    `"${py}" -m compileall src`,
    `"${py}" -m pytest -q --junitxml=specguard/pytest.xml`,
    `"${py}" -m pytest -q --cov=src --cov-report=xml:specguard/coverage.xml`,
  ];

  let last = { code: 0, stdout: "", stderr: "" };
  for (const c of cmds) {
    last = await runCmd(c, repoRoot, output);
    if (last.code !== 0 && c.includes("compileall")) break;
  }
  return last;
}

// -----------------------------
// VS Code activate
// -----------------------------
export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel("SpecGuard");
  context.subscriptions.push(output);

  context.subscriptions.push(
  vscode.commands.registerCommand("specguard.openPanel", () => {
    SpecGuardPanel.createOrShow(context.extensionUri);
  })
);
  context.subscriptions.push(vscode.commands.registerCommand("specguard.generateAndRun", async () => {
    try {
      output.show(true);
      const repoRoot = getRepoRoot();
      const fsd = readFsd(repoRoot);
      const ai = await loadAi(context);

      output.appendLine("=== SpecGuard: Baseline (Generate & Run) ===");

      const available = availableCodeIndex(repoRoot);
      const contract = await geminiJson<TestContract>(ai, MODEL, promptExtractContract(fsd, available), CONTRACT_SCHEMA);
      contract.version = 1;
      contract.generated_at = new Date().toISOString();
      saveContract(repoRoot, contract);

      await generateOrUpdateTests(ai, repoRoot, contract.scenarios, output);

      await runPipeline(repoRoot, output);

      const junit = parsePytestJUnit(path.join(repoRoot, "specguard/pytest.xml"));
      const coverage = computeSpecCoverage(contract, repoRoot);
      const report = renderReportMd({ title: "SpecGuard Report (Baseline)", contract, junit, coverage });

      writeText(path.join(repoRoot, "specguard/report.md"), report);

      const pct = coverage.total ? Math.round((coverage.covered / coverage.total) * 100) : 0;
     vscode.window.showInformationMessage(`✅ Baseline created: ${coverage.total} scenarios, Spec Coverage ${pct}%`);
    } catch (e: any) {
      vscode.window.showErrorMessage(`SpecGuard error: ${e.message ?? String(e)}`);
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand("specguard.detectDriftAndUpdate", async () => {
    try {
      output.show(true);
      const repoRoot = getRepoRoot();
      const oldContract = loadContract(repoRoot);
      if (!oldContract) throw new Error("No existing contract. Run Baseline first.");

      const fsd = readFsd(repoRoot);
      const ai = await loadAi(context);

      output.appendLine("=== SpecGuard: Drift (Detect & Update) ===");

      const available = availableCodeIndex(repoRoot);
      const newContract = await geminiJson<TestContract>(ai, MODEL, promptExtractContract(fsd, available), CONTRACT_SCHEMA);
      newContract.version = oldContract.version + 1;
      newContract.generated_at = new Date().toISOString();

      const drift = computeDrift(oldContract, newContract);
      saveContract(repoRoot, newContract);

      // update tests only for added + changed
      const toUpdate = [
        ...drift.added,
        ...drift.changed.map(c => c.after),
      ];

      await generateOrUpdateTests(ai, repoRoot, toUpdate, output);

      // mark removed as deprecated blocks
      for (const s of drift.removed) {
        const rel = testFileForModule(s.module);
        const abs = path.join(repoRoot, rel);
        if (!exists(abs)) continue;
        const content = deprecateBlock(readText(abs), s.id);
        writeText(abs, content);
        output.appendLine(`⚠️ Deprecated ${s.id} in ${rel}`);
      }

      // recommendations (for changed+added)
      const repoFiles = [...listPythonFiles(repoRoot, "src"), ...listPythonFiles(repoRoot, "tests")];
      const recResp = await geminiJson<{ recommendations: CodeRecommendation[] }>(
        ai,
        MODEL,
        promptRecommendations(toUpdate, repoFiles),
        RECOMMENDATIONS_SCHEMA
      );

      const driftMd = renderDriftReportMd(drift, recResp.recommendations);
      writeText(path.join(repoRoot, "specguard/drift_report.md"), driftMd);
    vscode.window.showInformationMessage(
    `🔄 Drift detected: +${drift.added.length} / ~${drift.changed.length} / -${drift.removed.length}`
);

    } catch (e: any) {
      vscode.window.showErrorMessage(`SpecGuard error: ${e.message ?? String(e)}`);
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand("specguard.rerunAndRefresh", async () => {
    try {
      output.show(true);
      const repoRoot = getRepoRoot();
      const contract = loadContract(repoRoot);
      if (!contract) throw new Error("No contract found. Run Baseline first.");

      output.appendLine("=== SpecGuard: Rerun (Refresh report) ===");

      await runPipeline(repoRoot, output);

      const junit = parsePytestJUnit(path.join(repoRoot, "specguard/pytest.xml"));
      const coverage = computeSpecCoverage(contract, repoRoot);
      const report = renderReportMd({ title: "SpecGuard Report (Updated)", contract, junit, coverage });

      writeText(path.join(repoRoot, "specguard/report.md"), report);

      const pct = coverage.total ? Math.round((coverage.covered / coverage.total) * 100) : 0;
      const status = junit.failed === 0 ? "PASS" : "FAIL";
     vscode.window.showInformationMessage(`✅ Validation complete: ${status} — Spec Coverage ${pct}%`);

    } catch (e: any) {
      vscode.window.showErrorMessage(`SpecGuard error: ${e.message ?? String(e)}`);
    }
  }));
}

export function deactivate() {}