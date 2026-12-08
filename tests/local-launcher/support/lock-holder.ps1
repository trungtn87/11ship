param(
  [Parameter(Mandatory = $true)][string]$Launcher,
  [string]$Id = 'holder',
  [string]$Step = 'holder',
  [string]$ReadyFile = '',
  [string]$EventFile = '',
  [int]$StartDelayMs = 0,
  [int]$HoldMs = 1000
)
$ErrorActionPreference = 'Stop'
. $Launcher

function Write-HelperEvent([string]$What) {
  if (!$EventFile) { return }
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try {
      [IO.File]::AppendAllText($EventFile, ('{0} {1} {2}' -f [DateTime]::UtcNow.Ticks, $Id, $What) + "`n")
      return
    } catch { Start-Sleep -Milliseconds 50 }
  }
}

if ($StartDelayMs -gt 0) { Start-Sleep -Milliseconds $StartDelayMs }
Write-HelperEvent 'try'
try {
  Use-LaunchLock $Step {
    Write-HelperEvent 'enter'
    if ($ReadyFile) { [IO.File]::WriteAllText($ReadyFile, 'ready') }
    Start-Sleep -Milliseconds $HoldMs
    Write-HelperEvent 'exit'
  }
} catch {
  Write-HelperEvent 'failed'
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 3
}
exit 0
