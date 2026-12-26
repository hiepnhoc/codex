const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// The parts of the installers that write files of the user's: Codex's config.toml and, on
// Windows, the launcher. Their functions run on their own here; nothing gets installed.
const install = path.join(__dirname, '../install');

function tempDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fusebox-install-'));
  return name ? (fs.mkdirSync(path.join(dir, name)), path.join(dir, name)) : dir;
}

const table = `
[model_providers.fusebox]
name = "Fusebox"
base_url = "http://127.0.0.1:8317/v1"
wire_api = "responses"
`;
const CASES = [
  { name: 'no file yet', before: '', head: 'model_provider = "fusebox"\nmodel = "gpt-6-astra"\n', uses: true },
  { name: 'text beyond ASCII', before: '# Của tôi: “été”\napproval_policy = "never"\n', head: 'model_provider = "fusebox"\nmodel = "gpt-6-astra"\n', uses: true },
  { name: 'a model of its own', before: 'model = "gpt-6-luna"\n', head: 'model_provider = "fusebox"\n', uses: true },
  { name: 'keys of a table are not top-level ones', before: '[profiles.work]\nmodel_provider = "openai"\nmodel = "o"\n', head: 'model_provider = "fusebox"\nmodel = "gpt-6-astra"\n', uses: true },
  { name: 'another provider is chosen', before: 'model_provider = "openai" # mine\n\n[tools]\nweb = true\n', head: '', uses: false },
  { name: 'chosen already, without its table', before: '"model_provider" = \'fusebox\'\r\n', head: 'model = "gpt-6-astra"\n', uses: true },
];

// `add` turns every <n>/config.toml in the folder into <n>/new.toml, and says for each in
// turn whether Codex uses Fusebox now.
function checkCodexConfig(add) {
  const dir = tempDir();
  CASES.forEach(({ before }, n) => {
    fs.mkdirSync(path.join(dir, String(n)));
    if (before) fs.writeFileSync(path.join(dir, String(n), 'config.toml'), before);
  });
  const says = add(dir).trim().split(/\s+/);
  CASES.forEach(({ name, before, head, uses }, n) => {
    const after = fs.readFileSync(path.join(dir, String(n), 'new.toml'), 'utf8');
    const kept = before.trimEnd();
    assert.ok(after.startsWith(head + kept), `${name}: ${JSON.stringify(after)}`);
    assert.match(after.slice(head.length + kept.length), /^\r?\n+\[model_providers/, name);
    assert.ok(after.endsWith(table), name);
    assert.equal(says[n], uses ? 'yes' : 'no', `${name}: whether Codex uses Fusebox now`);
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

const bash = (script, cwd) => spawnSync('bash', ['-s'], { input: script, cwd, encoding: 'utf8' });
const noBash = bash('exit 0', __dirname).status === 0 ? false : 'no bash here';

test('install.sh adds the provider to config.toml and says whether Codex uses it', { skip: noBash }, () => {
  const sh = fs.readFileSync(path.join(install, 'install.sh'), 'utf8');
  const from = sh.indexOf('toml_top_level() {'), to = sh.indexOf('\nCODEX_DONE=', from);
  assert.ok(from >= 0 && to > from, 'install.sh no longer has toml_top_level .. CODEX_DONE');
  checkCodexConfig((dir) => {
    const run = bash(`set -euo pipefail\nPORT=8317\n${sh.slice(from, to)}
      for n in ${CASES.map((_, n) => n).join(' ')}; do
        with_fusebox_provider "$n/config.toml" > "$n/new.toml"
        if uses_fusebox "$n/new.toml"; then echo yes; else echo no; fi
      done\n`, dir);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  });
});

// Defines install.ps1's functions, then runs the script given.
function powershell(script, dir) {
  const file = path.join(dir, 'test.ps1');
  fs.writeFileSync(file, `\ufeff$ErrorActionPreference = 'Stop'
$errors = $null; $tokens = $null
$ast = [Management.Automation.Language.Parser]::ParseFile('${path.join(install, 'install.ps1').replaceAll("'", "''")}', [ref]$tokens, [ref]$errors)
if ($errors) { throw $errors[0].ToString() }
$ast.FindAll({ $args[0] -is [Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { Invoke-Expression $_.Extent.Text }
$Port = 8317
${script}
`);
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  return run.stdout.trim();
}
const noWindows = process.platform === 'win32' ? false : 'Windows PowerShell only';

test('install.ps1 adds the provider to config.toml and says whether Codex uses it', { skip: noWindows }, () => {
  checkCodexConfig((dir) => powershell(`
foreach ($n in 0..${CASES.length - 1}) {
  $from = Join-Path $PSScriptRoot "$n\\config.toml"
  $toml = if (Test-Path $from) { [IO.File]::ReadAllText($from) } else { '' }
  $toml = Add-FuseboxProvider $toml
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot "$n\\new.toml"), $toml, (New-Object Text.UTF8Encoding $false))
  if (Test-UsesFusebox $toml) { 'yes' } else { 'no' }
}`, dir));
});

test('install.ps1 reads and writes config.toml as UTF-8 by itself', { skip: noWindows }, () => {
  const ps1 = fs.readFileSync(path.join(install, 'install.ps1'), 'utf8');
  const codex = ps1.slice(ps1.indexOf('\nif ($Codex) {'), ps1.indexOf('\n}\n', ps1.indexOf('\nif ($Codex) {')) + 3);
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.toml'), '# été\nmodel = "gpt-6-luna"\n');
  powershell(`$Codex = $true; $env:CODEX_HOME = $PSScriptRoot\n${codex}`, dir);
  assert.equal(fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'), `model_provider = "fusebox"\n# été\nmodel = "gpt-6-luna"\n${table}`);
  assert.equal(fs.readFileSync(path.join(dir, 'config.toml.bak'), 'utf8'), '# été\nmodel = "gpt-6-luna"\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Windows launcher works in a folder of any name and starts a failed Fusebox again', { skip: noWindows }, () => {
  const dir = tempDir("Nghĩa's ‘été’");
  const home = path.join(dir, '.fusebox');
  // Node stands in for Fusebox: it knows no --config, says so and exits with 9.
  try {
    fs.linkSync(process.execPath, path.join(dir, 'fusebox.exe'));
  } catch {
    fs.copyFileSync(process.execPath, path.join(dir, 'fusebox.exe'));
  }
  powershell(`
$InstallDir = $PSScriptRoot; $FuseboxHome = Join-Path $PSScriptRoot '.fusebox'; $Launcher = Join-Path $PSScriptRoot 'run-fusebox.ps1'; $TaskName = 'x'
function New-ScheduledTaskAction { }; function New-ScheduledTaskTrigger { }; function New-ScheduledTaskSettingsSet { }; function New-ScheduledTaskPrincipal { }
function Register-ScheduledTask { }; function Unregister-ScheduledTask { }; function Start-ScheduledTask { }
Install-Service`, dir);
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'run-fusebox.ps1'), '-RestartAfter', '0'], { encoding: 'utf8' });
  assert.equal(run.status, 9, `the task ends with Fusebox's own exit code: ${run.stdout}${run.stderr}`);
  assert.deepEqual(fs.readdirSync(home).sort(), ['fusebox.err.log', 'fusebox.err.log.1', 'fusebox.log'], 'it ran again and kept the log of the run before');
  assert.match(fs.readFileSync(path.join(home, 'fusebox.err.log'), 'utf8'), /--config/);
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});
