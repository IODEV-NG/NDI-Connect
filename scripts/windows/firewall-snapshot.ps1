<#
.SYNOPSIS
  READ-ONLY snapshot of the Windows firewall state, for the NDI Connect firewall validation.

.DESCRIPTION
  Collects inbound firewall rules (with program path, protocol, ports, profiles), firewall
  profile settings, network categories, who listens on the NDI ports, and whether the
  current user is an administrator. Writes one JSON file. It changes NOTHING on the machine.
  Compare two snapshots with:  node scripts/windows/firewall-compare.mjs before.json after.json

  Works in Windows PowerShell 5.1 and PowerShell 7. Needs no elevation (some rule details
  may be hidden from non-administrators; the file records whether it ran elevated).

.EXAMPLE
  .\firewall-snapshot.ps1 -Label "P3-before" -OutDir C:\fwtest
#>
param(
  [Parameter(Mandatory = $true)][string]$Label,
  [string]$OutDir = (Join-Path $env:USERPROFILE 'fw-validation')
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$os = Get-CimInstance Win32_OperatingSystem

# Map filters by the rule they belong to (the filter's InstanceID equals the rule's Name).
$ports = @{}
Get-NetFirewallPortFilter -All | ForEach-Object { $ports[$_.InstanceID] = $_ }
$apps = @{}
Get-NetFirewallApplicationFilter -All | ForEach-Object { $apps[$_.InstanceID] = $_ }

$rules = foreach ($rule in (Get-NetFirewallRule -All)) {
  if ($rule.Direction -ne 'Inbound') { continue }
  $port = $ports[$rule.Name]
  $app = $apps[$rule.Name]
  [pscustomobject]@{
    name        = $rule.Name
    displayName = $rule.DisplayName
    group       = $rule.Group
    enabled     = [string]$rule.Enabled
    direction   = [string]$rule.Direction
    action      = [string]$rule.Action
    profile     = [string]$rule.Profile
    program     = if ($app) { [string]$app.Program } else { '' }
    protocol    = if ($port) { [string]$port.Protocol } else { '' }
    localPort   = if ($port) { ($port.LocalPort -join ',') } else { '' }
  }
}

$profiles = Get-NetFirewallProfile | ForEach-Object {
  [pscustomobject]@{
    name                 = [string]$_.Name
    enabled              = [string]$_.Enabled
    defaultInboundAction = [string]$_.DefaultInboundAction
  }
}

$connections = Get-NetConnectionProfile | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; interface = $_.InterfaceAlias; category = [string]$_.NetworkCategory }
}

$listeners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalPort -in 8080, 8443, 8787, 8788 } | ForEach-Object {
    $process = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
    [pscustomobject]@{ port = $_.LocalPort; address = $_.LocalAddress; pid = $_.OwningProcess; process = if ($process) { $process.ProcessName } else { '' } }
  }

$snapshot = [pscustomobject]@{
  label       = $Label
  takenAt     = (Get-Date).ToString('o')
  machine     = [pscustomobject]@{
    os      = $os.Caption
    build   = $os.BuildNumber
    user    = $identity.Name
    isAdmin = $isAdmin
  }
  profiles    = @($profiles)
  connections = @($connections)
  listeners   = @($listeners)
  rules       = @($rules)
}

$file = Join-Path $OutDir ("snapshot-{0}.json" -f ($Label -replace '[^A-Za-z0-9._-]', '_'))
$snapshot | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 -Path $file
Write-Host ("Wrote {0}  ({1} inbound rules, admin={2})" -f $file, @($rules).Count, $isAdmin)
