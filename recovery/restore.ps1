<#
.SYNOPSIS
  把本仓库的 source/ 覆盖回一个干净的 DSH checkout（上游同版本）。

.DESCRIPTION
  -Check  只比对：报告哪些文件与上游不同、哪些缺失
  -Apply  实际覆盖（被覆盖的文件先存 .bak-restore-<时间戳>）
  默认 dry-run，不写任何文件。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$UpstreamRoot,
    [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$UpstreamRoot = [System.IO.Path]::GetFullPath($UpstreamRoot)
$SrcRoot = Join-Path $RepoRoot 'source'

if (-not (Test-Path (Join-Path $UpstreamRoot '.git'))) {
    throw "$UpstreamRoot 不是 git 仓库 —— 先 clone 上游并 checkout 到基线 commit"
}

$meta = Get-Content (Join-Path $RepoRoot 'upstream.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$head = (git -C $UpstreamRoot rev-parse HEAD).Trim()
Write-Host "上游 HEAD : $head"
Write-Host "基线 commit: $($meta.commit)"
if ($head -ne $meta.commit) {
    Write-Warning "HEAD 与基线不一致 —— 覆盖后可能混入别的版本内容，确认后再说"
}

$files = Get-ChildItem $SrcRoot -Recurse -File
Write-Host "待恢复文件: $($files.Count)"
$diff = 0; $same = 0; $missing = 0
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

foreach ($f in $files) {
    $rel = $f.FullName.Substring($SrcRoot.Length).TrimStart('\')
    $dst = Join-Path $UpstreamRoot $rel
    if (-not (Test-Path $dst)) {
        Write-Host "  [新增] $rel" -ForegroundColor Yellow
        $missing++
    }
    else {
        $a = (Get-FileHash $f.FullName -Algorithm SHA256).Hash
        $b = (Get-FileHash $dst -Algorithm SHA256).Hash
        if ($a -ne $b) { Write-Host "  [不同] $rel" -ForegroundColor Cyan; $diff++ }
        else { $same++; continue }
    }
    if ($Apply) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
        if (Test-Path $dst) { Copy-Item $dst "$dst.bak-restore-$stamp" -Force }
        Copy-Item $f.FullName $dst -Force
    }
}

Write-Host ""
Write-Host "一致 $same · 不同 $diff · 新增 $missing"
if (-not $Apply) {
    Write-Host "（dry-run，未写任何文件；确认后加 -Apply）" -ForegroundColor Yellow
}
else {
    Write-Host "已覆盖。重建：pnpm install && pnpm run build:desktop" -ForegroundColor Green
}
