# Adds or removes this plugin's entry in the current user's OpenCode cli.json.
# Used by the Windows installer and uninstaller; safe to run by hand.
#   cli-config.ps1 -Action add    -PluginPath C:\path\to\plugin
#   cli-config.ps1 -Action remove -PluginPath C:\path\to\plugin
param(
  [Parameter(Mandatory = $true)][ValidateSet('add', 'remove')][string]$Action,
  [Parameter(Mandatory = $true)][string]$PluginPath,
  [string]$ConfigPath
)
$ErrorActionPreference = 'Stop'

if (-not $ConfigPath) {
  $base = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
  $ConfigPath = Join-Path $base 'opencode\cli.json'
}
$package = ($PluginPath -replace '\\', '/').TrimEnd('/')

function Same-Package($entry) {
  $value = if ($entry -is [string]) { $entry } elseif ($entry -and $entry.PSObject.Properties['package']) { $entry.package } else { $null }
  if (-not ($value -is [string])) { return $false }
  return (($value -replace '\\', '/').TrimEnd('/')) -ieq $package
}

# ConvertTo-Json in Windows PowerShell pads its output oddly; re-indent it to two spaces.
function Format-Json([string]$json) {
  $indent = 0
  $lines = foreach ($line in ($json -split "`r?`n")) {
    $text = $line.Trim()
    if ($text -match '^[\}\]]') { $indent = [Math]::Max(0, $indent - 1) }
    $out = ('  ' * $indent) + ($text -replace '":\s+', '": ')
    if ($text -match '[\{\[]$') { $indent++ }
    $out
  }
  $lines -join "`n"
}

if (Test-Path -LiteralPath $ConfigPath) {
  $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
  try { $config = $raw | ConvertFrom-Json } catch { Write-Error "$ConfigPath is not valid JSON. Nothing was changed."; exit 1 }
  if (-not ($config -is [pscustomobject])) { Write-Error "$ConfigPath does not hold a JSON object. Nothing was changed."; exit 1 }
} elseif ($Action -eq 'remove') {
  Write-Output "No $ConfigPath; nothing to remove."
  exit 0
} else {
  $config = [pscustomobject]@{ '$schema' = 'https://opencode.ai/v2/cli.json' }
}

$plugins = @()
if ($config.PSObject.Properties['plugins']) {
  if ($null -ne $config.plugins -and -not ($config.plugins -is [array])) { Write-Error "`"plugins`" in $ConfigPath is not a list. Nothing was changed."; exit 1 }
  $plugins = @($config.plugins)
}
$present = @($plugins | Where-Object { Same-Package $_ }).Count -gt 0

if ($Action -eq 'add') {
  if ($present) { Write-Output "Already present in $ConfigPath"; exit 0 }
  $plugins += [pscustomobject]@{ package = $package; options = [pscustomobject]@{ language = 'en' } }
} else {
  if (-not $present) { Write-Output "Not present in $ConfigPath"; exit 0 }
  $plugins = @($plugins | Where-Object { -not (Same-Package $_) })
}

if ($plugins.Count -gt 0) {
  $config | Add-Member -NotePropertyName plugins -NotePropertyValue $plugins -Force
} elseif ($config.PSObject.Properties['plugins']) {
  $config.PSObject.Properties.Remove('plugins')
}

$dir = Split-Path -Parent $ConfigPath
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
if (Test-Path -LiteralPath $ConfigPath) {
  $stamp = Get-Date -Format yyyyMMddHHmmss
  $backup = "$ConfigPath.bak-$stamp"
  for ($i = 2; Test-Path -LiteralPath $backup; $i++) { $backup = "$ConfigPath.bak-$stamp-$i" }
  Copy-Item -LiteralPath $ConfigPath -Destination $backup
}
$json = Format-Json ($config | ConvertTo-Json -Depth 32)
[IO.File]::WriteAllText($ConfigPath, $json + "`n", (New-Object Text.UTF8Encoding($false)))
Write-Output "$(if ($Action -eq 'add') { 'Added to' } else { 'Removed from' }) $ConfigPath"
