# Open the selected worktree's interactive menu in its own console.
$ErrorActionPreference = 'Stop'
Start-Process -FilePath powershell.exe -WorkingDirectory (Get-Location).Path -ArgumentList @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.\tools\local\11ship-launcher.ps1', '-Command', 'Menu'
)
