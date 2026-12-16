<#
.SYNOPSIS
  Experimental: registry placement imports the whole artifact as Administrator.
  File placement checks before writing, leaving a race window.
  Place (or remove) canary decoy files for THIS Windows machine.
  Reads household\tokens.json. Idempotent; never overwrites or deletes a file that is not our decoy.
  Host names match case-insensitively against $env:COMPUTERNAME (or -HostName).
.EXAMPLE
  .\place-windows.ps1 -DryRun
  .\place-windows.ps1
  .\place-windows.ps1 -Remove
  Sensitive Command (.reg) tokens need an elevated (Administrator) PowerShell to place and remove.
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$Remove,
  [string]$HostName = $env:COMPUTERNAME,
  [string]$Dir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'household')
)
$ErrorActionPreference = 'Stop'

$regPath = Join-Path $Dir 'tokens.json'
if (-not (Test-Path -LiteralPath $regPath)) { throw "registry not found: $regPath" }
$all = @((Get-Content -LiteralPath $regPath -Raw -Encoding UTF8 | ConvertFrom-Json).tokens)
$tokens = @($all | Where-Object { $_.host -ieq $HostName -and $_.os -eq 'windows' })
if ($tokens.Count -eq 0) {
  Write-Output "No tokens in the registry for host '$HostName' (os=windows)."
  Write-Output "Hosts in the registry: $((@($all | ForEach-Object { $_.host }) | Sort-Object -Unique) -join ', ')"
  Write-Output "Use -HostName NAME if this machine's name differs from the registry."
  exit 1
}

function Expand-Target([string]$p) {
  $p = $p -replace '^~(?=[\\/]|$)', $env:USERPROFILE
  [Environment]::ExpandEnvironmentVariables($p)
}
function IsAdmin {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Same([string]$a, [string]$b) {
  (Test-Path -LiteralPath $a -PathType Leaf) -and (Test-Path -LiteralPath $b -PathType Leaf) -and
    ((Get-FileHash -LiteralPath $a).Hash -eq (Get-FileHash -LiteralPath $b).Hash)
}
# Registry keys a Sensitive Command .reg creates. Only keys ending in an .exe name are ours to delete
# (e.g. ...\Image File Execution Options\whoami.exe), never their parents.
function Get-TokenKeys([string]$regFile) {
  Get-Content -LiteralPath $regFile | ForEach-Object { if ($_ -match '^\[(HKEY_[^\]]+\.exe)\]\s*$') { $Matches[1] } } |
    Sort-Object -Unique
}
function Test-Key([string]$key, [string]$view) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'   # reg.exe writes to stderr when missing
  & reg.exe query $key "/reg:$view" 2>&1 | Out-Null; $found = ($LASTEXITCODE -eq 0)
  $ErrorActionPreference = $old; $found
}
# After removing a decoy, delete its folder if now empty, but only two or more levels under the
# user profile (e.g. Documents\ssh-and-vpn-keys-export, never Documents) and never in synced folders.
function Remove-EmptyParent([string]$path, $cloud) {
  if ($cloud) { return }
  $parent = Split-Path -Parent $path
  $root = $env:USERPROFILE.TrimEnd('\') + '\'
  if (-not $parent.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return }
  if (-not $parent.Substring($root.Length).Contains('\')) { return }
  if (@(Get-ChildItem -LiteralPath $parent -Force).Count -eq 0) {
    Remove-Item -LiteralPath $parent; Write-Output "REMOVED $parent (empty folder)"
  }
}

$placed = 0; $ok = 0; $skipped = 0; $removed = 0
foreach ($t in $tokens) {
  if ($t.embedded_in) { Write-Output "INSIDE  $($t.id) (its text lives in $($t.embedded_in)'s file)"; continue }
  $target = Expand-Target $t.path
  $post = $t.post   # '', 'folder-token' (desktop.ini) or 'reg-import'
  $src = if ($t.artifact) { Join-Path $Dir $t.artifact } else { '' }

  if ($Remove) {
    if ($post -eq 'reg-import') {
      if (-not $src -or -not (Test-Path -LiteralPath $src)) { Write-Output "SKIP    $($t.id) (artifact missing; cannot tell which keys to remove)"; continue }
      if (-not (IsAdmin)) { Write-Output "SKIP    $($t.id) (needs Administrator PowerShell to remove registry keys)"; continue }
      foreach ($k in Get-TokenKeys $src) {
        foreach ($v in '64', '32') {
          if (-not (Test-Key $k $v)) { continue }
          if ($DryRun) { Write-Output "WOULD DELETE $($t.id) $k (/reg:$v)" }
          else { & reg.exe delete $k /f "/reg:$v" | Out-Null; Write-Output "DELETED $($t.id) $k (/reg:$v)" }
        }
      }
      $removed++; continue
    }
    $victim = if ($post -eq 'folder-token') { Join-Path $target 'desktop.ini' } else { $target }
    if (-not (Test-Path -LiteralPath $victim)) { Write-Output "ABSENT  $($t.id) $victim"; continue }
    # Safety: only delete a file identical to our decoy, never a real user file.
    if ($src -and (Same $src $victim)) {
      if ($DryRun) { Write-Output "WOULD REMOVE $($t.id) $victim" }
      else {
        attrib -h -s "$victim" | Out-Null
        Remove-Item -Force -LiteralPath $victim
        Write-Output "REMOVED $($t.id) $victim"
        if ($post -eq 'folder-token') {
          attrib -s "$target" | Out-Null
          if (@(Get-ChildItem -LiteralPath $target -Force).Count -eq 0) { Remove-Item -LiteralPath $target; Write-Output "REMOVED $target (empty decoy folder)" }
        } else { Remove-EmptyParent $victim $t.cloud }
      }
      $removed++
    } else { Write-Output "KEPT    $($t.id) $victim (differs from the decoy; not touched)" }
    continue
  }

  if ($t.status -notin @('minted','placed')) { Write-Output "SKIP    $($t.id) (status=$($t.status); only minted or placed tokens are placed)"; $skipped++; continue }
  if (-not $src -or -not (Test-Path -LiteralPath $src)) { Write-Output "SKIP    $($t.id) (artifact missing: $($t.artifact))"; $skipped++; continue }

  if ($post -eq 'reg-import') {
    if (-not (IsAdmin)) { Write-Output "SKIP    $($t.id) (needs Administrator PowerShell for .reg import)"; $skipped++; continue }
    $keys = @(Get-TokenKeys $src)
    $missing = @(foreach ($k in $keys) { foreach ($v in '64', '32') { if (-not (Test-Key $k $v)) { "$k /reg:$v" } } })
    if ($keys.Count -gt 0 -and $missing.Count -eq 0) { Write-Output "OK      $($t.id) registry keys already present (64 and 32-bit)"; $ok++; continue }
    if ($DryRun) { Write-Output "WOULD IMPORT $($t.id) $src (64 and 32-bit views)" }
    else {
      & reg.exe import $src /reg:64 | Out-Null
      & reg.exe import $src /reg:32 | Out-Null
      Write-Output "IMPORTED $($t.id) $src"
    }
    $placed++; continue
  }

  if ($post -eq 'folder-token') {
    # target is the decoy FOLDER; artifact is the desktop.ini token file
    $ini = Join-Path $target 'desktop.ini'
    if (Test-Path -LiteralPath $target) {
      if (Same $src $ini) { Write-Output "OK      $($t.id) $target (already placed)"; $ok++ }
      else { Write-Output "EXISTS  $($t.id) $target (a folder is already there; left alone)"; $skipped++ }
      continue
    }
    if ($DryRun) { Write-Output "WOULD PLACE $($t.id) -> $target (folder token)"; $placed++; continue }
    New-Item -ItemType Directory -Path $target | Out-Null
    Copy-Item -LiteralPath $src -Destination $ini
    attrib +s "$target" | Out-Null
    attrib +h +s "$ini" | Out-Null
    Write-Output "PLACED  $($t.id) -> $target (folder token; add a Defender exclusion for it)"
    $placed++; continue
  }

  if (Test-Path -LiteralPath $target) {
    if (Same $src $target) { Write-Output "OK      $($t.id) $target (already placed)"; $ok++ }
    else { Write-Output "EXISTS  $($t.id) $target (a different file is there; left alone)"; $skipped++ }
    continue
  }
  if ($DryRun) { Write-Output "WOULD PLACE $($t.id) -> $target"; $placed++; continue }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
  Copy-Item -LiteralPath $src -Destination $target
  Write-Output "PLACED  $($t.id) -> $target"
  $placed++
}

Write-Output '---'
if ($Remove) { Write-Output "host=$HostName removed=$removed dry_run=$($DryRun.IsPresent)" }
else { Write-Output "host=$HostName placed=$placed already_ok=$ok skipped=$skipped dry_run=$($DryRun.IsPresent)" }
