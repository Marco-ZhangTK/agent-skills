# 安装 markdown-reader 插件到 Antigravity 用户插件目录
$ErrorActionPreference = 'Stop'
$TargetDir = Join-Path $HOME '.gemini\config\plugins\markdown-reader'
$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Installing markdown-reader to $TargetDir ..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

# 复制插件源码（跳过 node_modules / data / .git）
Get-ChildItem -Path $SourceDir -Force | Where-Object {
  $_.Name -notin @('node_modules', 'data', '.git')
} | ForEach-Object {
  Copy-Item -Path $_.FullName -Destination $TargetDir -Recurse -Force
}

Push-Location $TargetDir
try {
  npm install --no-audit --no-fund
  npm run build
} finally {
  Pop-Location
}

Write-Host "Done! Open Antigravity and enable Markdown Reader in Plugins." -ForegroundColor Green
