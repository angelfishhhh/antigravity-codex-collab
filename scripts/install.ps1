<#
.SYNOPSIS
  Install or update the Antigravity `codex-collab` plugin on Windows.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -CodexBin "D:\Tools\codex-cli\node_modules\.bin\codex.cmd"
#>
param(
    [string]$PluginDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\codex-collab"),
    [string]$CodexBin = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

Write-Host "==> Deploying codex-collab plugin to $PluginDir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path `
    $PluginDir, `
    (Join-Path $PluginDir "assets"), `
    (Join-Path $PluginDir "skills\codex-collab"), `
    (Join-Path $PluginDir "server"), `
    (Join-Path $PluginDir "ui\src") | Out-Null

# 1. Sync source files (preserving existing .venv / node_modules / runtime data)
Copy-Item -Force (Join-Path $RepoRoot "plugin.json") (Join-Path $PluginDir "plugin.json")
if (Test-Path (Join-Path $RepoRoot "assets")) {
    Copy-Item -Force -Recurse (Join-Path $RepoRoot "assets\*") (Join-Path $PluginDir "assets")
}
Copy-Item -Force (Join-Path $RepoRoot "skills\codex-collab\SKILL.md") (Join-Path $PluginDir "skills\codex-collab\SKILL.md")
Copy-Item -Force (Join-Path $RepoRoot "server\codex_mcp_server.py") (Join-Path $PluginDir "server\codex_mcp_server.py")
Copy-Item -Force (Join-Path $RepoRoot "server\requirements.txt") (Join-Path $PluginDir "server\requirements.txt")

foreach ($f in @("package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "index.html")) {
    $srcFile = Join-Path $RepoRoot "ui\$f"
    if (Test-Path $srcFile) {
        Copy-Item -Force $srcFile (Join-Path $PluginDir "ui\$f")
    }
}
Copy-Item -Force -Recurse (Join-Path $RepoRoot "ui\src\*") (Join-Path $PluginDir "ui\src")

# 2. Setup isolated Python virtualenv & install MCP SDK
$VenvDir = Join-Path $PluginDir "server\.venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$ReqFile = Join-Path $PluginDir "server\requirements.txt"

if (Get-Command uv -ErrorAction SilentlyContinue) {
    Write-Host "==> Using uv to prepare Python environment..." -ForegroundColor Cyan
    if (-not (Test-Path $VenvPython)) {
        uv venv $VenvDir
    }
    uv pip install --python $VenvPython -r $ReqFile
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    Write-Host "==> Using py -3 to prepare Python environment..." -ForegroundColor Cyan
    if (-not (Test-Path $VenvPython)) {
        py -3 -m venv $VenvDir
    }
    & $VenvPython -m pip install -r $ReqFile
} else {
    Write-Host "==> Using python to prepare Python environment..." -ForegroundColor Cyan
    if (-not (Test-Path $VenvPython)) {
        python -m venv $VenvDir
    }
    & $VenvPython -m pip install -r $ReqFile
}

# 3. Build single-file MCP App UI
Write-Host "==> Building Codex Console single-file UI..." -ForegroundColor Cyan
$UiDir = Join-Path $PluginDir "ui"
if (Test-Path (Join-Path $UiDir "package-lock.json")) {
    npm --prefix $UiDir ci
} else {
    npm --prefix $UiDir install
}
npm --prefix $UiDir run build

# 4. Generate machine-local mcp_config.json from template
$Template = Get-Content -Raw -Encoding UTF8 (Join-Path $RepoRoot "mcp_config.template.json")
$ResolvedPython = ($VenvPython -replace "\\", "/")
$ConfigJson = $Template.Replace("__PYTHON_EXECUTABLE__", $ResolvedPython)

if ($CodexBin) {
    $Obj = $ConfigJson | ConvertFrom-Json
    $Obj.mcpServers.'codex-executor'.env | Add-Member -NotePropertyName "CODEX_BIN" -NotePropertyValue ($CodexBin -replace "\\", "/") -Force
    $ConfigJson = $Obj | ConvertTo-Json -Depth 10
}

[System.IO.File]::WriteAllText(
    (Join-Path $PluginDir "mcp_config.json"),
    $ConfigJson,
    (New-Object System.Text.UTF8Encoding($false))
)

Write-Host ""
Write-Host "Done! Plugin installed to: $PluginDir" -ForegroundColor Green
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  1. Ensure OpenAI Codex CLI is installed and logged in: npm install -g @openai/codex && codex login"
Write-Host "  2. In Antigravity, refresh 'codex-collab_codex-executor' under MCP Servers (if updating an existing install)."
Write-Host "  3. Open 'Codex Console' from the side pane '+' menu or left sidebar."
