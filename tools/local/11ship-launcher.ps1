[CmdletBinding()]
param(
  [ValidateSet('Menu','Start','Update','Test','Stop','Status','InstallShortcut','App')]
  [string]$Command = 'Menu',
  [ValidateSet('Admin','Food','Ship')]
  [string]$App,
  [switch]$Yes,
  [switch]$KeepDatabases,
  [switch]$ForceDependencies,
  [switch]$NoPause,
  [string]$RelaunchToken,
  [string]$RelaunchFromSha,
  [string]$RelaunchToSha,
  [string]$RelaunchLauncherHash
)

$ErrorActionPreference = 'Stop'
function Initialize-LauncherPaths([string]$Repo) {
  $script:Repo = $Repo
  $script:StateDir = Join-Path $Repo '.11ship-local'
  $script:StateFile = Join-Path $script:StateDir 'backend.json'
  $script:InstallState = Join-Path $script:StateDir 'installed-lock.sha256'
  $script:LastTest = Join-Path $script:StateDir 'last-test.json'
  $script:LastRun = Join-Path $script:StateDir 'last-run.json'
  $script:Logs = Join-Path $script:StateDir 'logs'
  $script:Compose = Join-Path $Repo 'compose.dev.yml'
  $script:EnvFile = Join-Path $Repo '.env'
  $script:LockFile = Join-Path $script:StateDir 'launch.lock'
  $script:GateFile = Join-Path $script:StateDir 'launch.gate'
  $script:LockInfoFile = Join-Path $script:StateDir 'launch.lock.info.json'
  $script:UatPinFile = Join-Path $script:StateDir 'uat-pin.json'
  $script:LauncherPath = Join-Path (Join-Path (Join-Path $Repo 'tools') 'local') '11ship-launcher.ps1'
  $script:RelaunchScript = $script:LauncherPath
  $script:BackendDist = Join-Path (Join-Path (Join-Path $Repo 'apps') 'backend') 'dist'
  $script:BackendScript = Join-Path $script:BackendDist 'main.js'
  $script:BackendManifestFile = Join-Path $script:BackendDist 'build-manifest.json'
}
Initialize-LauncherPaths ((Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path)
$script:ExtraSecrets = @()
$script:LockHandle = $null
$script:LockDepth = 0
$script:LockStep = ''
$script:TakeoverPending = $false
$script:IsRelaunched = $false
$script:LauncherStale = $false
$script:RelaunchExitCode = 0
$script:RelaunchTakeoverSeconds = 60
$script:UpdateResult = $null

function Write-Info([string]$Message) { Write-Host "[11Ship] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "[PASS] $Message" -ForegroundColor Green }
function Write-WarnLine([string]$Message) { Write-Host "[WARN] $Message" -ForegroundColor Yellow }
function Fail([string]$Message,[string]$Code='') {
  if ($Code) { throw "[FAIL] $Message (mã lỗi: $Code)" }
  throw "[FAIL] $Message"
}
function Ensure-Dirs { New-Item -ItemType Directory -Force -Path $script:StateDir,$script:Logs | Out-Null }
function Invoke-InRepo([scriptblock]$Body) { Push-Location -LiteralPath $script:Repo; try { & $Body } finally { Pop-Location } }
function Command-Exists([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
function Run([string]$File,[string[]]$Arguments) {
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { Fail "$File thất bại (exit $LASTEXITCODE)." }
}
function Capture([string]$File,[string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $value = & $File @Arguments 2>&1; $code = $LASTEXITCODE }
  finally { $ErrorActionPreference = $previous }
  if ($code -ne 0) { return $null }
  return (($value | Out-String).Trim())
}
function File-HashOrEmpty([string]$Path) {
  if (!(Test-Path -LiteralPath $Path)) { return '' }
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

function Get-LauncherIdentity { return (File-HashOrEmpty $script:LauncherPath) }
$script:LoadedLauncherHash = Get-LauncherIdentity

function ConvertFrom-DotEnvValue([string]$Raw) {
  $value = "$Raw".Trim()
  if ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[$value.Length-1] -eq '"') -or ($value[0] -eq "'" -and $value[$value.Length-1] -eq "'"))) {
    return $value.Substring(1, $value.Length - 2)
  }
  return ($value -replace '\s+#.*$','')
}
function Read-DotEnvFile {
  $result = @{}
  if (!(Test-Path -LiteralPath $script:EnvFile)) { return $result }
  foreach ($line in Get-Content -LiteralPath $script:EnvFile -Encoding UTF8) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { $result[$matches[1]] = ConvertFrom-DotEnvValue $matches[2] }
  }
  return $result
}
function Read-DotEnvNames {
  if (!(Test-Path -LiteralPath $script:EnvFile)) { Fail 'Thiếu .env. Sao chép từ .env.example và điền secret local.' 'ENV_FILE_MISSING' }
  return Read-DotEnvFile
}
function Get-KnownSecrets {
  $list = @()
  try {
    $envMap = Read-DotEnvFile
    foreach ($key in @($envMap.Keys)) {
      if ($key -notmatch '(?i)(PASSWORD|SECRET|KEYRING|TOKEN|DATABASE_URL|HMAC_KEY)') { continue }
      $value = [string]$envMap[$key]
      if ($key -notmatch '(?i)DATABASE_URL') { $list += $value }
      if ($key -match '(?i)KEYRING') { foreach ($entry in $value.Split(',')) { $i = $entry.IndexOf(':'); if ($i -ge 0) { $list += $entry.Substring($i + 1) } } }
      if ($key -match '(?i)DATABASE_URL') {
        $m = [regex]::Match($value, '://[^:/@\s]*:(.*)@')
        if ($m.Success) { $list += $m.Groups[1].Value; try { $list += [Uri]::UnescapeDataString($m.Groups[1].Value) } catch { } }
      }
    }
  } catch { }
  return @($list + $script:ExtraSecrets)
}
function Protect-Text([string]$Text,[string[]]$Secrets=@()) {
  if ([string]::IsNullOrEmpty($Text)) { return $Text }
  $out = $Text
  foreach ($secret in @($Secrets | Where-Object { $_ -and $_.Length -ge 4 } | Sort-Object -Property Length -Descending)) { $out = $out.Replace($secret, '***') }
  return [regex]::Replace($out, '(?i)\b([a-z][a-z0-9+.\-]*://)([^\s/:@]*):([^\s/@]*)@', '$1$2:***@')
}
function Assert-LocalEnv {
  $envMap = Read-DotEnvNames
  foreach ($name in @('APP_ENV','DATABASE_URL','DEV_DB_PASSWORD','TEST_DB_PASSWORD','AUTH_OTP_HMAC_SECRET','CRYPTO_ACTIVE_KEY_ID','CRYPTO_KEYRING')) {
    if (!$envMap.ContainsKey($name) -or [string]::IsNullOrWhiteSpace($envMap[$name])) { Fail "Thiếu biến bắt buộc: $name" 'ENV_VARIABLE_MISSING' }
  }
  if ($envMap.APP_ENV -ne 'development') { Fail 'APP_ENV trong .env phải là development cho launcher local.' 'ENV_NOT_DEVELOPMENT' }
  $u = $null
  try { $u = [Uri]$envMap.DATABASE_URL } catch { }
  if (!$u -or $u.Host -notin @('127.0.0.1','localhost') -or $u.Port -ne 5432 -or $u.AbsolutePath -ne '/ship11_dev' -or $u.UserInfo.Split(':')[0] -ne 'ship11_dev') {
    Fail 'DATABASE_URL phải trỏ đúng DB DEV local (ship11_dev@127.0.0.1:5432/ship11_dev).' 'DEV_TARGET_GUARD'
  }
  return $envMap
}
function Assert-Tools {
  if ($env:OS -ne 'Windows_NT') { Fail 'Launcher chỉ hỗ trợ Windows.' 'NOT_WINDOWS' }
  foreach ($tool in @('git.exe','node.exe','npm.cmd')) { if (!(Command-Exists $tool)) { Fail "Không tìm thấy $tool." 'TOOL_MISSING' } }
  $node = "$(Capture 'node.exe' @('--version'))".TrimStart('v')
  if ($node -ne '24.21.0') { Fail "Node phải là 24.21.0; hiện tại $node." 'NODE_VERSION' }
  $npm = "$(Capture 'npm.cmd' @('--version'))"
  if (!$npm.StartsWith('11.')) { Fail "npm phải thuộc major 11; hiện tại $npm." 'NPM_VERSION' }
  if ($npm -ne '11.9.0') { Write-WarnLine "npm $npm khác bản khóa 11.9.0; CI dùng 11.9.0." }
  Assert-Docker
}
function Assert-Docker {
  if (!(Command-Exists 'docker.exe')) { Fail 'Không tìm thấy Docker. Hãy cài Docker Desktop rồi thử lại.' 'DOCKER_UNAVAILABLE' }
  if ((Capture 'docker.exe' @('info','--format','{{.ServerVersion}}')) -eq $null) { Fail 'Docker chưa chạy. Hãy mở Docker Desktop, chờ báo "Engine running" rồi thử lại.' 'DOCKER_UNAVAILABLE' }
  if ((Capture 'docker.exe' @('compose','version')) -eq $null) { Fail 'Docker Compose không khả dụng. Hãy cập nhật Docker Desktop.' 'DOCKER_UNAVAILABLE' }
}
function Compose([string[]]$Arguments) { Run 'docker.exe' (@('compose','--env-file',$script:EnvFile,'-f',$script:Compose) + $Arguments) }
function Wait-ContainerHealthy([string]$Name,[int]$TimeoutSeconds=90) {
  $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    $state = Capture 'docker.exe' @('inspect','--format','{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',$Name)
    if ($state -eq 'healthy') { Write-Ok "$Name healthy"; return }
    Start-Sleep -Seconds 2
  } while ([DateTime]::UtcNow -lt $until)
  Fail "$Name không healthy sau $TimeoutSeconds giây." 'CONTAINER_UNHEALTHY'
}
function Set-ProcessEnv([string]$Name,$Value) {
  if ($null -eq $Value -or "$Value" -eq '') { Remove-Item -LiteralPath "Env:$Name" -ErrorAction SilentlyContinue }
  else { [Environment]::SetEnvironmentVariable($Name, [string]$Value, 'Process') }
}
function Invoke-WithEnv([hashtable]$Variables,[scriptblock]$Body) {
  $saved = @{}
  foreach ($name in @($Variables.Keys)) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
  try {
    foreach ($name in @($Variables.Keys)) { Set-ProcessEnv $name $Variables[$name] }
    & $Body
  } finally {
    foreach ($name in @($saved.Keys)) { Set-ProcessEnv $name $saved[$name] }
  }
}

$script:StaleMessage = 'Launcher này đã được thay bằng bản mới sau Update và sẽ không chạy thêm lệnh nào. Hãy đóng cửa sổ rồi mở lại launcher để dùng bản mới.'
function Test-IsWindows { return ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) }
function Get-LockWaitSeconds {
  $seconds = 120
  $raw = [Environment]::GetEnvironmentVariable('SHIP11_LOCK_TIMEOUT_SECONDS', 'Process')
  $parsed = 0
  if ($raw -and [int]::TryParse($raw, [ref]$parsed) -and $parsed -ge 1 -and $parsed -lt 120) { $seconds = $parsed }
  return $seconds
}
function Open-ExclusiveFile([string]$Path) {
  try {
    return [IO.File]::Open($Path, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch {
    $inner = $_.Exception
    while ($inner.InnerException) { $inner = $inner.InnerException }
    $busy = ($inner -is [IO.IOException]) -and !($inner -is [IO.FileNotFoundException]) -and !($inner -is [IO.DirectoryNotFoundException]) -and !($inner -is [IO.PathTooLongException])
    if ($busy) { return $null }
    Fail "Không mở được tệp khóa $([IO.Path]::GetFileName($Path)): $($inner.Message)" 'LAUNCH_LOCK_UNAVAILABLE'
  }
}
function Write-LockInfo([string]$Step) {
  try {
    $info = [ordered]@{ pid = $PID; step = $Step; sinceUtc = [DateTime]::UtcNow.ToString('o'); repo = $script:Repo }
    $temporary = "$($script:LockInfoFile).$PID.tmp"
    [IO.File]::WriteAllText($temporary, ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temporary -Destination $script:LockInfoFile -Force
  } catch { }
}
function Remove-LockInfo { try { Remove-Item -LiteralPath $script:LockInfoFile -Force -ErrorAction SilentlyContinue } catch { } }
function Get-LockInfoText {
  try {
    if (!(Test-Path -LiteralPath $script:LockInfoFile)) { return '' }
    $info = Get-Content -Raw -LiteralPath $script:LockInfoFile | ConvertFrom-Json
    return "thao tác '$($info.step)', PID $($info.pid), từ $($info.sinceUtc) UTC (chỉ để hiển thị, có thể đã cũ)"
  } catch { return '' }
}
function Wait-ForLaunchLock([string]$Step,[bool]$Takeover) {
  $timeout = Get-LockWaitSeconds
  $started = [DateTime]::UtcNow
  $deadline = $started.AddSeconds($timeout)
  $lastNote = $started
  $announced = $false
  $pause = 250
  if ($Takeover) { $pause = 100 }
  while ($true) {
    $handle = $null
    if ($Takeover) { $handle = Open-ExclusiveFile $script:LockFile }
    else {
      $gate = Open-ExclusiveFile $script:GateFile
      if ($gate) {
        try { $handle = Open-ExclusiveFile $script:LockFile } finally { $gate.Dispose() }
      }
    }
    if ($handle) { return $handle }
    $now = [DateTime]::UtcNow
    $timedOut = ($now -ge $deadline)
    if ($timedOut -or !$announced -or ($now - $lastNote).TotalSeconds -ge 15) {
      $who = Get-LockInfoText
      $detail = ''
      if ($who) { $detail = " Đang giữ khóa: $who." }
      if ($timedOut) {
        Fail "Đã chờ $timeout giây mà chưa lấy được khóa dùng chung của checkout này (bước '$Step').$detail Launcher không chiếm khóa và không dừng tiến trình đang giữ khóa; hãy đợi thao tác đó xong rồi chạy lại." 'LAUNCH_LOCK_TIMEOUT'
      }
      Write-Info "Đang chờ khóa dùng chung (LAUNCH_LOCK_WAIT) trước bước '$Step'; tối đa $timeout giây.$detail"
      $announced = $true
      $lastNote = $now
    }
    Start-Sleep -Milliseconds $pause
  }
}
function Enter-LaunchLock([string]$Step) {
  Ensure-Dirs
  $handle = Wait-ForLaunchLock $Step ([bool]$script:TakeoverPending)
  $script:TakeoverPending = $false
  $owned = $false
  try {
    $onDisk = ''
    try { $onDisk = Get-LauncherIdentity }
    catch {
      Fail "Không đọc được file launcher để xác minh mã đang chạy ($($_.Exception.Message)). Chưa làm gì cả và khóa đã được trả; hãy thử lại sau khi file không còn bị chương trình khác giữ." 'LAUNCHER_IDENTITY_UNREADABLE'
    }
    if (!$script:LoadedLauncherHash -or !$onDisk -or $onDisk -ne $script:LoadedLauncherHash) {
      $script:LauncherStale = $true
      Fail 'Mã launcher đang chạy trong cửa sổ này khác bản launcher hiện có trên đĩa (checkout đã được cập nhật trong lúc chờ khóa, hoặc không đọc được file launcher). Chưa làm gì cả. Hãy đóng cửa sổ này rồi mở lại launcher để dùng bản mới.' 'LAUNCHER_RELOAD_REQUIRED'
    }
    $script:LockHandle = $handle
    $script:LockDepth = 1
    $script:LockStep = $Step
    $owned = $true
  } finally {
    if (!$owned) { try { $handle.Dispose() } catch { } }
  }
  Write-LockInfo $Step
}
function Exit-LaunchLock {
  $handle = $script:LockHandle
  $script:LockHandle = $null
  $script:LockDepth = 0
  $script:LockStep = ''
  if ($handle) {
    Remove-LockInfo
    try { $handle.Dispose() } catch { }
  }
}
function Use-LaunchLock([string]$Step,[scriptblock]$Body) {
  if ($script:LauncherStale) { Fail $script:StaleMessage 'LAUNCHER_RELOAD_REQUIRED' }
  if ($script:LockDepth -gt 0) {
    if (!$script:LockHandle) { Fail $script:StaleMessage 'LAUNCHER_RELOAD_REQUIRED' }
    $outerStep = $script:LockStep
    $script:LockDepth++
    $script:LockStep = $Step
    Write-LockInfo $Step
    try { & $Body }
    finally {
      $script:LockDepth--
      $script:LockStep = $outerStep
      if ($script:LockHandle) { Write-LockInfo $outerStep }
    }
    return
  }
  Enter-LaunchLock $Step
  try { & $Body }
  finally { Exit-LaunchLock }
}

function ConvertTo-QuotedArgument([string]$Value) {
  if ($Value -eq '') { return '""' }
  if ($Value -notmatch '[\s"]') { return $Value }
  return '"' + $Value.Replace('"', '\"') + '"'
}
function Get-RelaunchArguments([string]$CommandName,[string]$Token,[string]$FromSha,[string]$ToSha,[string]$LauncherHash) {
  $list = New-Object 'Collections.Generic.List[string]'
  $list.Add('-Command'); $list.Add($CommandName)
  if ($CommandName -eq 'App' -and $App) { $list.Add('-App'); $list.Add([string]$App) }
  if ($Yes) { $list.Add('-Yes') }
  if ($KeepDatabases) { $list.Add('-KeepDatabases') }
  if ($ForceDependencies) { $list.Add('-ForceDependencies') }
  $list.Add('-NoPause')
  $list.Add('-RelaunchToken'); $list.Add($Token)
  $list.Add('-RelaunchFromSha'); $list.Add($FromSha)
  $list.Add('-RelaunchToSha'); $list.Add($ToSha)
  $list.Add('-RelaunchLauncherHash'); $list.Add($LauncherHash)
  return @($list.ToArray())
}
function Start-LauncherProcess([string[]]$Arguments) {
  $exe = (Get-Process -Id $PID).Path
  if (!$exe) { if (Test-IsWindows) { $exe = 'powershell.exe' } else { $exe = 'pwsh' } }
  $parts = @('-NoProfile','-ExecutionPolicy','Bypass','-File',(ConvertTo-QuotedArgument $script:RelaunchScript)) + @($Arguments | ForEach-Object { ConvertTo-QuotedArgument $_ })
  if (Test-IsWindows) { $process = Start-Process -FilePath $exe -ArgumentList $parts -NoNewWindow -PassThru }
  else { $process = Start-Process -FilePath $exe -ArgumentList $parts -PassThru }
  $null = $process.Handle
  return $process
}
function Open-GateWithin([int]$Seconds) {
  $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
  while ($true) {
    $gate = Open-ExclusiveFile $script:GateFile
    if ($gate) { return $gate }
    if ([DateTime]::UtcNow -ge $deadline) { return $null }
    Start-Sleep -Milliseconds 50
  }
}
function Invoke-LauncherRelaunch([string]$CommandName,[string]$FromSha,[string]$ToSha,[string]$LauncherHash) {
  if ($script:IsRelaunched) { Fail 'Bản launcher mới không được tự chạy lại lần nữa (chỉ một lần cho mỗi Update).' 'RELAUNCH_LIMIT' }
  if (!$script:LockHandle -or $script:LockDepth -lt 1) { Fail 'Chỉ chạy lại launcher khi đang giữ khóa dùng chung.' 'RELAUNCH_FAILED' }
  $script:LauncherStale = $true
  $token = [Guid]::NewGuid().ToString('N')
  $arguments = Get-RelaunchArguments $CommandName $token $FromSha $ToSha $LauncherHash
  $gate = Open-GateWithin 30
  if (!$gate) { Fail 'Không lấy được cổng bàn giao khóa trong 30 giây; không chạy lại launcher.' 'RELAUNCH_FAILED' }
  $process = $null
  $childHolds = $false
  try {
    try { $process = Start-LauncherProcess $arguments }
    catch { Fail "Không khởi động được bản launcher mới: $($_.Exception.Message)" 'RELAUNCH_FAILED' }
    $handle = $script:LockHandle
    $script:LockHandle = $null
    Remove-LockInfo
    $handle.Dispose()
    $deadline = [DateTime]::UtcNow.AddSeconds($script:RelaunchTakeoverSeconds)
    while ($true) {
      if ($process.HasExited) { break }
      $probe = Open-ExclusiveFile $script:LockFile
      if ($probe) { $probe.Dispose() } else { $childHolds = $true; break }
      if ([DateTime]::UtcNow -ge $deadline) { break }
      Start-Sleep -Milliseconds 100
    }
    if (!$childHolds -and !$process.HasExited) {
      $back = Open-ExclusiveFile $script:LockFile
      if ($back) {
        $script:LockHandle = $back
        try { $process.Kill() } catch { }
        Fail "Bản launcher mới không nhận khóa trong $($script:RelaunchTakeoverSeconds) giây; đã dừng nó và trả khóa. Chưa chạy bước nào bằng bản mới." 'RELAUNCH_FAILED'
      }
    }
  } finally {
    if ($gate) { $gate.Dispose() }
  }
  $null = $process.WaitForExit()
  $code = [int]$process.ExitCode
  $script:RelaunchExitCode = $code
  return $code
}
function Assert-RelaunchParameters {
  if ("$RelaunchToken" -cnotmatch '^[0-9a-f]{32}$' -or "$RelaunchFromSha" -cnotmatch '^[0-9a-f]{40}$' -or "$RelaunchToSha" -cnotmatch '^[0-9a-f]{40}$' -or "$RelaunchLauncherHash" -cnotmatch '^[0-9a-f]{64}$') {
    Fail 'Tham số chạy lại launcher không hợp lệ.' 'RELAUNCH_ARGUMENTS_INVALID'
  }
  if ($Command -ne 'Update') { Fail 'Chỉ lệnh Update được chạy lại sau khi cập nhật launcher.' 'RELAUNCH_ARGUMENTS_INVALID' }
}

$script:BackendHost = '127.0.0.1'
$script:BackendPort = 3000
$script:ArtifactDesignVersion = '2.0.1'
$script:ProcessStopSeconds = 10
$script:BackendReadySeconds = 45
$script:BackendPollMilliseconds = 2000
$script:BuildExitCode = 0

function ConvertTo-Hex([byte[]]$Bytes) { return ([BitConverter]::ToString($Bytes).Replace('-', '').ToLowerInvariant()) }
function Test-Hex($Value,[int]$Length) {
  if ($Value -isnot [string]) { return $false }
  return ($Value -cmatch ('^[0-9a-f]{' + $Length + '}$'))
}
function Test-Property($Object,[string]$Name) { return [bool]($Object -and $Object.PSObject.Properties[$Name]) }
function Test-IntegerValue($Value) { return ($Value -is [int] -or $Value -is [long]) }
function ConvertTo-UtcText($Value) {
  if ($null -eq $Value) { return $null }
  if ($Value -is [DateTime]) { return $Value.ToUniversalTime().ToString('o') }
  if ($Value -isnot [string] -or $Value -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$') { return $null }
  $parsed = [DateTime]::MinValue
  if ([DateTime]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) { return $parsed.ToUniversalTime().ToString('o') }
  return $null
}
function ConvertTo-ComparablePath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return '' }
  try { return [IO.Path]::GetFullPath($Path).TrimEnd([char[]]'\/') } catch { return '' }
}
function Test-SamePath([string]$Left,[string]$Right) {
  $a = ConvertTo-ComparablePath $Left
  $b = ConvertTo-ComparablePath $Right
  if (!$a -or !$b) { return $false }
  return [string]::Equals($a, $b, [StringComparison]::OrdinalIgnoreCase)
}
function Format-ShortSha([string]$Value) {
  if ("$Value".Length -ge 7) { return "$Value".Substring(0, 7) }
  return 'không rõ'
}
function Format-ShortFingerprint([string]$Value) {
  if ("$Value".Length -ge 12) { return "$Value".Substring(0, 12) }
  return 'không rõ'
}
function Assert-LockHeld([string]$What) {
  if ($script:LauncherStale -or $script:LockDepth -lt 1 -or !$script:LockHandle) {
    Fail "Thao tác '$What' đổi artifact hoặc process nên chỉ được chạy khi đang giữ khóa dùng chung của checkout; chưa làm gì cả." 'LAUNCH_LOCK_REQUIRED'
  }
}
function Write-TextAtomic([string]$Path,[string]$Text) {
  $directory = Split-Path -Parent $Path
  $temporary = Join-Path $directory ([IO.Path]::GetFileName($Path) + '.' + [Guid]::NewGuid().ToString('N') + '.tmp')
  try {
    [IO.File]::WriteAllText($temporary, $Text, (New-Object Text.UTF8Encoding($false)))
    for ($attempt = 1; $true; $attempt++) {
      try {
        if (Test-Path -LiteralPath $Path -PathType Leaf) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) } else { [IO.File]::Move($temporary, $Path) }
        break
      } catch {
        if ($attempt -ge 5) { throw }
        Start-Sleep -Milliseconds 100
      }
    }
  } catch {
    $reason = $_.Exception.Message
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    Fail "Không ghi được tệp trạng thái '$([IO.Path]::GetFileName($Path))' (ghi tạm rồi đổi tên thất bại; tệp cũ được giữ nguyên): $reason" 'STATE_WRITE_FAILED'
  }
}
function Read-JsonObject([string]$Path) {
  if (!(Test-Path -LiteralPath $Path)) { return [pscustomobject]@{ State = 'MISSING'; Data = $null; Detail = '' } }
  $text = $null
  try { $text = [IO.File]::ReadAllText($Path, (New-Object Text.UTF8Encoding($false))) }
  catch { return [pscustomobject]@{ State = 'UNREADABLE'; Data = $null; Detail = "$($_.Exception.Message)" } }
  $data = $null
  try { $data = $text | ConvertFrom-Json } catch { return [pscustomobject]@{ State = 'INVALID'; Data = $null; Detail = 'không phải JSON hợp lệ' } }
  if ($null -eq $data -or $data -isnot [pscustomobject]) { return [pscustomobject]@{ State = 'INVALID'; Data = $null; Detail = 'không phải một đối tượng JSON' } }
  return [pscustomobject]@{ State = 'OK'; Data = $data; Detail = '' }
}

function Get-TargetText($Target,[string]$Name,[string]$Default) {
  if ($Target -and $Target.PSObject.Properties[$Name] -and "$($Target.$Name)") { return "$($Target.$Name)" }
  return $Default
}
function Get-BackendTarget {
  return [pscustomobject]@{
    Kind = 'backend'
    AppId = 'BACKEND'
    Name = 'backend'
    Label = 'Backend'
    LabelMid = 'backend'
    Noun = 'backend 11Ship'
    Action = 'khởi động backend'
    RegistryName = 'backend.json'
    LogPrefix = 'backend'
    StartFailedCode = 'BACKEND_START_FAILED'
    NotReadyCode = 'BACKEND_NOT_READY'
    Host = [string]$script:BackendHost
    Port = [int]$script:BackendPort
    Script = $script:BackendScript
    ArtifactDir = $script:BackendDist
    ManifestFile = $script:BackendManifestFile
    RegistryFile = $script:StateFile
  }
}
function Get-HeadSha {
  $sha = Capture 'git.exe' @('-C', $script:Repo, 'rev-parse', 'HEAD')
  if ("$sha" -cnotmatch '^[0-9a-f]{40}$') { Fail 'Không đọc được commit hiện tại (git rev-parse HEAD lỗi); dừng an toàn, chưa build hay chạy gì cả.' 'GIT_STATE_UNREADABLE' }
  return $sha
}

function Get-ArtifactFingerprint([string]$Directory) {
  if (!(Test-Path -LiteralPath $Directory -PathType Container)) { return $null }
  $root = (Resolve-Path -LiteralPath $Directory).Path.TrimEnd([char[]]'\/')
  $names = New-Object 'Collections.Generic.List[string]'
  $fullPaths = New-Object 'Collections.Generic.Dictionary[string,string]'
  foreach ($file in @(Get-ChildItem -LiteralPath $root -Recurse -File -Force)) {
    $relative = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
    if ($relative -ceq 'build-manifest.json') { continue }
    $names.Add($relative)
    $fullPaths[$relative] = $file.FullName
  }
  if (!$names.Count) { return $null }
  $ordered = $names.ToArray()
  [Array]::Sort($ordered, [StringComparer]::Ordinal)
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $lines = New-Object 'Collections.Generic.List[string]'
    foreach ($relative in $ordered) { $lines.Add($relative + '|' + (ConvertTo-Hex ($sha.ComputeHash([IO.File]::ReadAllBytes($fullPaths[$relative]))))) }
    return (ConvertTo-Hex ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines.ToArray() -join "`n")))))
  } finally { $sha.Clear() }
}
function Get-ManifestProblem($Data,[string]$AppId) {
  foreach ($name in @('app_id', 'source_sha', 'build_fingerprint', 'built_at', 'design_version')) {
    if (!(Test-Property $Data $name)) { return "thiếu trường $name" }
  }
  if ($Data.app_id -isnot [string] -or $Data.app_id -cne $AppId) { return "app_id không phải $AppId" }
  if (!(Test-Hex $Data.source_sha 40)) { return 'source_sha phải là 40 ký tự hex thường' }
  if (!(Test-Hex $Data.build_fingerprint 64)) { return 'build_fingerprint phải là 64 ký tự hex thường' }
  if (!(ConvertTo-UtcText $Data.built_at)) { return 'built_at không phải thời điểm UTC hợp lệ' }
  if ($Data.design_version -isnot [string] -or $Data.design_version -cnotmatch '^[0-9A-Za-z._-]{1,32}$') { return 'design_version không hợp lệ' }
  return ''
}
function Write-BuildManifest($Target,[string]$SourceSha,[string]$Fingerprint) {
  Assert-LockHeld 'ghi manifest artifact'
  $manifest = [ordered]@{
    app_id = $Target.AppId
    source_sha = $SourceSha
    build_fingerprint = $Fingerprint
    built_at = [DateTime]::UtcNow.ToString('o')
    design_version = $script:ArtifactDesignVersion
  }
  Write-TextAtomic $Target.ManifestFile (($manifest | ConvertTo-Json) + "`n")
  return [pscustomobject]$manifest
}
function Read-BuildManifest($Target) {
  $read = Read-JsonObject $Target.ManifestFile
  if ($read.State -eq 'MISSING') { return [pscustomobject]@{ State = 'MISSING'; Manifest = $null; Detail = '' } }
  if ($read.State -ne 'OK') { return [pscustomobject]@{ State = $read.State; Manifest = $null; Detail = $read.Detail } }
  $problem = Get-ManifestProblem $read.Data $Target.AppId
  if ($problem) { return [pscustomobject]@{ State = 'INVALID'; Manifest = $null; Detail = $problem } }
  $data = $read.Data
  $manifest = [pscustomobject]@{
    app_id = [string]$data.app_id
    source_sha = [string]$data.source_sha
    build_fingerprint = [string]$data.build_fingerprint
    built_at = (ConvertTo-UtcText $data.built_at)
    design_version = [string]$data.design_version
  }
  return [pscustomobject]@{ State = 'OK'; Manifest = $manifest; Detail = '' }
}
function Get-ArtifactState($Target) {
  $read = Read-BuildManifest $Target
  if ($read.State -eq 'MISSING') { return [pscustomobject]@{ State = 'MISSING'; Manifest = $null; Text = 'chưa có manifest (chưa build bằng launcher, hoặc lần build gần nhất lỗi)' } }
  if ($read.State -ne 'OK') { return [pscustomobject]@{ State = $read.State; Manifest = $null; Text = "manifest không dùng được ($($read.Detail))" } }
  $fingerprint = $null
  try { $fingerprint = Get-ArtifactFingerprint $Target.ArtifactDir }
  catch { return [pscustomobject]@{ State = 'UNREADABLE'; Manifest = $read.Manifest; Text = "không đọc được file build ($($_.Exception.Message))" } }
  if (!$fingerprint) { return [pscustomobject]@{ State = 'NO_ARTIFACT'; Manifest = $read.Manifest; Text = 'thư mục build trống hoặc không tồn tại' } }
  if ($fingerprint -cne $read.Manifest.build_fingerprint) { return [pscustomobject]@{ State = 'CHANGED'; Manifest = $read.Manifest; Text = 'file build đã đổi sau lần ghi manifest (manifest cũ, không còn mô tả đúng thư mục build)' } }
  return [pscustomobject]@{ State = 'OK'; Manifest = $read.Manifest; Text = '' }
}

function Get-RegistryProblem($Data,$Target) {
  foreach ($name in @('schema', 'app_id', 'pid', 'started_utc', 'repo', 'executable', 'script', 'host', 'port', 'source_sha', 'build_fingerprint', 'built_at', 'design_version')) {
    if (!(Test-Property $Data $name)) { return "thiếu trường $name" }
  }
  if (!(Test-IntegerValue $Data.schema) -or [long]$Data.schema -ne 1) { return 'schema không được hỗ trợ' }
  if ($Data.app_id -isnot [string] -or $Data.app_id -cne $Target.AppId) { return "app_id không phải $($Target.AppId)" }
  if (!(Test-IntegerValue $Data.pid) -or [long]$Data.pid -lt 1 -or [long]$Data.pid -gt 2147483647) { return 'pid không hợp lệ' }
  if (!(ConvertTo-UtcText $Data.started_utc)) { return 'started_utc không phải thời điểm UTC hợp lệ' }
  foreach ($name in @('repo', 'executable', 'script', 'host')) {
    if ($Data.$name -isnot [string] -or [string]::IsNullOrWhiteSpace($Data.$name)) { return "$name không hợp lệ" }
  }
  if (!(Test-IntegerValue $Data.port) -or [long]$Data.port -lt 1 -or [long]$Data.port -gt 65535) { return 'port không hợp lệ' }
  if (!(Test-Hex $Data.source_sha 40)) { return 'source_sha phải là 40 ký tự hex thường' }
  if (!(Test-Hex $Data.build_fingerprint 64)) { return 'build_fingerprint phải là 64 ký tự hex thường' }
  if (!(ConvertTo-UtcText $Data.built_at)) { return 'built_at không phải thời điểm UTC hợp lệ' }
  if ($Data.design_version -isnot [string] -or $Data.design_version -cnotmatch '^[0-9A-Za-z._-]{1,32}$') { return 'design_version không hợp lệ' }
  return ''
}
function Read-TargetRegistry($Target) {
  $read = Read-JsonObject $Target.RegistryFile
  if ($read.State -eq 'MISSING') { return [pscustomobject]@{ State = 'NONE'; Record = $null; Detail = '' } }
  if ($read.State -eq 'UNREADABLE') { return [pscustomobject]@{ State = 'UNREADABLE'; Record = $null; Detail = $read.Detail } }
  if ($read.State -ne 'OK') { return [pscustomobject]@{ State = 'CORRUPT'; Record = $null; Detail = $read.Detail } }
  if (!(Test-Property $read.Data 'schema')) { return [pscustomobject]@{ State = 'LEGACY'; Record = $null; Detail = '' } }
  $problem = Get-RegistryProblem $read.Data $Target
  if ($problem) { return [pscustomobject]@{ State = 'CORRUPT'; Record = $null; Detail = $problem } }
  $data = $read.Data
  $record = [pscustomobject]@{
    schema = [int]$data.schema
    app_id = [string]$data.app_id
    pid = [int]$data.pid
    started_utc = (ConvertTo-UtcText $data.started_utc)
    repo = [string]$data.repo
    executable = [string]$data.executable
    script = [string]$data.script
    host = [string]$data.host
    port = [int]$data.port
    source_sha = [string]$data.source_sha
    build_fingerprint = [string]$data.build_fingerprint
    built_at = (ConvertTo-UtcText $data.built_at)
    design_version = [string]$data.design_version
  }
  return [pscustomobject]@{ State = 'OK'; Record = $record; Detail = '' }
}
function Write-TargetRegistry($Target,$Details,$Manifest,[string]$Stdout,[string]$Stderr) {
  Assert-LockHeld 'ghi bản ghi process'
  $record = [ordered]@{
    schema = 1
    app_id = $Target.AppId
    pid = [int]$Details.ProcessId
    started_utc = (ConvertTo-UtcText $Details.StartUtc)
    repo = $script:Repo
    executable = [string]$Details.Executable
    script = $Target.Script
    host = $Target.Host
    port = [int]$Target.Port
    source_sha = $Manifest.source_sha
    build_fingerprint = $Manifest.build_fingerprint
    built_at = $Manifest.built_at
    design_version = $Manifest.design_version
    stdout = $Stdout
    stderr = $Stderr
  }
  Write-TextAtomic $Target.RegistryFile (($record | ConvertTo-Json) + "`n")
}
function Remove-TargetRegistry($Target) {
  Assert-LockHeld 'xóa bản ghi process'
  try { Remove-Item -LiteralPath $Target.RegistryFile -Force -ErrorAction Stop }
  catch {
    if (Test-Path -LiteralPath $Target.RegistryFile) { Fail "Không xóa được bản ghi process '$([IO.Path]::GetFileName($Target.RegistryFile))': $($_.Exception.Message)" 'STATE_WRITE_FAILED' }
  }
}

function Split-CommandLine([string]$Text) {
  $tokens = New-Object 'Collections.Generic.List[string]'
  $builder = New-Object Text.StringBuilder
  $inQuotes = $false
  $started = $false
  foreach ($character in "$Text".ToCharArray()) {
    if ($character -eq [char]'"') { $inQuotes = !$inQuotes; $started = $true; continue }
    if (!$inQuotes -and [char]::IsWhiteSpace($character)) {
      if ($started) { $tokens.Add($builder.ToString()); [void]$builder.Clear(); $started = $false }
      continue
    }
    [void]$builder.Append($character)
    $started = $true
  }
  if ($started) { $tokens.Add($builder.ToString()) }
  return @($tokens.ToArray())
}
function Get-ScriptArgument($Arguments) {
  if ($null -eq $Arguments) { return '' }
  $list = @($Arguments)
  for ($index = 1; $index -lt $list.Count; $index++) {
    $token = "$($list[$index])"
    if ($token -and !$token.StartsWith('-')) { return $token }
  }
  return ''
}
function Get-ProcessDetails([int]$ProcessId) {
  if (!(Test-IsWindows)) { throw 'Kiểm tra process chỉ được hỗ trợ trên Windows.' }
  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (!$process) { return $null }
  $start = $null
  try { $start = $process.StartTime.ToUniversalTime().ToString('o') } catch { }
  $cim = $null
  try { $cim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop } catch { }
  if (!$start -or !$cim -or !$cim.ExecutablePath) {
    if (!(Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { return $null }
    return [pscustomobject]@{ ProcessId = $ProcessId; Name = "$($process.ProcessName)"; Inspectable = $false; StartUtc = ''; Executable = ''; CommandLine = ''; Arguments = @() }
  }
  return [pscustomobject]@{
    ProcessId = $ProcessId
    Name = "$($process.ProcessName)"
    Inspectable = $true
    StartUtc = $start
    Executable = "$($cim.ExecutablePath)"
    CommandLine = "$($cim.CommandLine)"
    Arguments = @(Split-CommandLine "$($cim.CommandLine)")
  }
}
function Get-PortListeners([int]$Port) {
  if (!(Test-IsWindows)) { return [pscustomobject]@{ Readable = $false; Items = @(); Detail = 'chỉ hỗ trợ Windows' } }
  $rows = $null
  try { $rows = @(Get-NetTCPConnection -State Listen -ErrorAction Stop) }
  catch { return [pscustomobject]@{ Readable = $false; Items = @(); Detail = "$($_.Exception.Message)" } }
  $items = New-Object 'Collections.Generic.List[object]'
  foreach ($row in $rows) {
    if ([int]$row.LocalPort -eq $Port) { $items.Add([pscustomobject]@{ Address = "$($row.LocalAddress)"; ProcessId = [int]$row.OwningProcess }) }
  }
  return [pscustomobject]@{ Readable = $true; Items = @($items.ToArray()); Detail = '' }
}
function Initialize-ProcessNative {
  if ('ShipLauncher.ProcessNative' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace ShipLauncher {
  public static class ProcessNative {
    [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateProcess(IntPtr handle, uint exitCode);
    [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
  }
}
'@
}
function Stop-OwnedProcess([int]$ProcessId,[string]$ExpectedStartUtc) {
  if (!(Test-IsWindows)) { throw 'Dừng process chỉ được hỗ trợ trên Windows.' }
  $expected = ConvertTo-UtcText $ExpectedStartUtc
  if (!$expected) { throw 'Thiếu giờ khởi động đã xác minh của process; không dừng theo PID đơn lẻ.' }
  Initialize-ProcessNative
  $handle = [ShipLauncher.ProcessNative]::OpenProcess([uint32]0x00101001, $false, $ProcessId)
  if ($handle -eq [IntPtr]::Zero) {
    $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($code -eq 87) { return 'NOT_FOUND' }
    throw "OpenProcess lỗi (mã Win32 $code)"
  }
  try {
    $creation = [long]0; $exited = [long]0; $kernel = [long]0; $user = [long]0
    if (![ShipLauncher.ProcessNative]::GetProcessTimes($handle, [ref]$creation, [ref]$exited, [ref]$kernel, [ref]$user)) {
      throw "GetProcessTimes lỗi (mã Win32 $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
    }
    if ([DateTime]::FromFileTimeUtc($creation).ToString('o') -cne $expected) { return 'REPLACED' }
    if (![ShipLauncher.ProcessNative]::TerminateProcess($handle, [uint32]1)) {
      $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      if ([ShipLauncher.ProcessNative]::WaitForSingleObject($handle, [uint32]0) -ne 0) { throw "TerminateProcess lỗi (mã Win32 $code)" }
      return 'STOPPED'
    }
    if ([ShipLauncher.ProcessNative]::WaitForSingleObject($handle, [uint32]10000) -ne 0) { throw 'process chưa thoát sau lệnh dừng' }
    return 'STOPPED'
  } finally { [void][ShipLauncher.ProcessNative]::CloseHandle($handle) }
}
function Stop-StartedChild($Child) {
  try { if ($Child -and !$Child.HasExited) { $Child.Kill() } } catch { }
}

function Test-ProcessMatchesTarget($Details,$Target) {
  if (!$Details -or !$Details.Inspectable) { return $false }
  if ([IO.Path]::GetFileName("$($Details.Executable)") -cnotmatch '(?i)^node(\.exe)?$') { return $false }
  $scriptArgument = Get-ScriptArgument $Details.Arguments
  if (!$scriptArgument) { return $false }
  return (Test-SamePath $scriptArgument $Target.Script)
}
function New-Ownership([string]$Status,[string]$Text,$Registry,$Details) {
  return [pscustomobject]@{ Status = $Status; Text = $Text; Registry = $Registry; Details = $Details }
}
function Get-TargetOwnership($Target) {
  $registry = Read-TargetRegistry $Target
  if ($registry.State -eq 'NONE') { return (New-Ownership 'NONE' 'không có bản ghi process do launcher quản lý' $null $null) }
  if ($registry.State -eq 'UNREADABLE') { return (New-Ownership 'UNVERIFIED' "không đọc được tệp trạng thái ($($registry.Detail))" $null $null) }
  if ($registry.State -eq 'CORRUPT') { return (New-Ownership 'UNVERIFIED' "tệp trạng thái hỏng hoặc thiếu trường ($($registry.Detail))" $null $null) }
  if ($registry.State -eq 'LEGACY') { return (New-Ownership 'UNVERIFIED' 'tệp trạng thái do bản launcher cũ ghi, không có định danh (repo, lệnh chạy, commit, fingerprint)' $null $null) }
  $record = $registry.Record
  if (!(Test-SamePath $record.repo $script:Repo)) { return (New-Ownership 'UNVERIFIED' "bản ghi thuộc checkout khác ($($record.repo))" $record $null) }
  if (!(Test-SamePath $record.script $Target.Script) -or [int]$record.port -ne [int]$Target.Port -or $record.host -cne $Target.Host) {
    return (New-Ownership 'UNVERIFIED' 'bản ghi dùng script, host hoặc cổng khác cấu hình hiện tại' $record $null)
  }
  $details = $null
  try { $details = Get-ProcessDetails ([int]$record.pid) }
  catch { return (New-Ownership 'UNVERIFIED' "không kiểm tra được process PID $($record.pid) ($($_.Exception.Message))" $record $null) }
  if ($null -eq $details) { return (New-Ownership 'STALE' "process PID $($record.pid) đã kết thúc" $record $null) }
  if (!$details.Inspectable) { return (New-Ownership 'UNVERIFIED' "process PID $($record.pid) đang tồn tại nhưng không đọc được định danh (giờ khởi động, đường dẫn, dòng lệnh)" $record $details) }
  if ((ConvertTo-UtcText $details.StartUtc) -cne $record.started_utc) { return (New-Ownership 'STALE' "PID $($record.pid) đã được dùng lại bởi process khác (giờ khởi động khác bản ghi)" $record $details) }
  if (!(Test-SamePath $details.Executable $record.executable) -or !(Test-ProcessMatchesTarget $details $Target)) {
    return (New-Ownership 'UNVERIFIED' "process PID $($record.pid) có đúng giờ khởi động nhưng không phải node chạy script build của checkout này" $record $details)
  }
  return (New-Ownership 'OWNED' "process PID $($record.pid) khớp bản ghi" $record $details)
}
function Test-ConflictingListener([string]$Address) {
  return ("$Address" -in @('127.0.0.1', '0.0.0.0', '::', '::1', '[::]', '[::1]'))
}
function Get-TargetPortState($Target,[int]$OwnerProcessId) {
  $probe = $null
  try { $probe = Get-PortListeners ([int]$Target.Port) } catch { $probe = $null }
  if (!$probe -or !$probe.Readable) { return [pscustomobject]@{ State = 'UNREADABLE'; Foreign = @(); Owners = @() } }
  $relevant = @($probe.Items | Where-Object { Test-ConflictingListener $_.Address })
  if (!$relevant.Count) { return [pscustomobject]@{ State = 'FREE'; Foreign = @(); Owners = @() } }
  $owners = @($relevant | ForEach-Object { [int]$_.ProcessId } | Sort-Object -Unique)
  $foreign = @($owners | Where-Object { $OwnerProcessId -le 0 -or $_ -ne $OwnerProcessId })
  if ($foreign.Count) { return [pscustomobject]@{ State = 'FOREIGN'; Foreign = $foreign; Owners = $owners } }
  return [pscustomobject]@{ State = 'OURS'; Foreign = @(); Owners = $owners }
}
function Get-ProcessLabel([int]$ProcessId) {
  try {
    $details = Get-ProcessDetails $ProcessId
    if ($details) { return "PID $ProcessId ($($details.Name))" }
  } catch { }
  return "PID $ProcessId"
}
function Get-UnverifiedText($Target,$Ownership,[string]$Action) {
  $noun = Get-TargetText $Target 'Noun' 'backend 11Ship'
  $registryName = Get-TargetText $Target 'RegistryName' 'backend.json'
  return ("Không xác minh được process $($Target.Name) do launcher quản lý: $($Ownership.Text). Launcher dừng an toàn ($Action): không build, không migration, không khởi động hay dừng process nào và giữ nguyên tệp trạng thái. PID tồn tại hoặc cổng $($Target.Port) trả HTTP 200 không phải bằng chứng. Nếu chắc chắn không còn $noun nào đang chạy: đóng process node đang giữ cổng $($Target.Port) (nếu có), xóa .11ship-local\$registryName rồi chạy lại.")
}
function Get-PortInUseText($Target,$Port) {
  $labels = @($Port.Foreign | ForEach-Object { Get-ProcessLabel ([int]$_) })
  return ("Cổng $($Target.Port) đang do process không thuộc launcher chiếm ($($labels -join ', ')). Launcher chỉ dừng process đã chứng minh là của mình nên không đụng tới nó, kể cả khi nó trả HTTP 200 đúng như backend. Hãy tự đóng dịch vụ đó rồi chạy lại. Chưa build, chưa migration, chưa khởi động hay dừng gì cả.")
}
function Get-TargetSituation($Target,[string]$Action) {
  $ownership = Get-TargetOwnership $Target
  if ($ownership.Status -eq 'UNVERIFIED') { Fail (Get-UnverifiedText $Target $ownership $Action) 'PROCESS_IDENTITY_UNVERIFIED' }
  $ownerProcessId = 0
  if ($ownership.Status -eq 'OWNED') { $ownerProcessId = [int]$ownership.Registry.pid }
  $port = Get-TargetPortState $Target $ownerProcessId
  if ($port.State -eq 'UNREADABLE') { Fail "Không đọc được process đang lắng nghe cổng $($Target.Port). Không chứng minh được cổng thuộc launcher nên dừng an toàn ($Action): chưa build, chưa migration, chưa khởi động hay dừng gì cả." 'PORT_OWNER_UNREADABLE' }
  if ($port.State -eq 'FOREIGN') { Fail (Get-PortInUseText $Target $port) 'PORT_IN_USE' }
  return [pscustomobject]@{ Ownership = $ownership; Port = $port }
}

function Wait-ProcessGone($Record,[int]$Seconds) {
  $until = [DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    $details = $null
    $known = $true
    try { $details = Get-ProcessDetails ([int]$Record.pid) } catch { $known = $false }
    if ($known) {
      if ($null -eq $details) { return $true }
      if ($details.Inspectable -and (ConvertTo-UtcText $details.StartUtc) -cne $Record.started_utc) { return $true }
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $until)
  return $false
}
function Stop-TargetProcess($Target,$Ownership) {
  Assert-LockHeld 'dừng process'
  if ($Ownership.Status -ne 'OWNED') { Fail 'Chỉ được dừng process đã xác minh là của launcher.' 'PROCESS_IDENTITY_UNVERIFIED' }
  $label = Get-TargetText $Target 'Label' 'Backend'
  $labelMid = Get-TargetText $Target 'LabelMid' 'backend'
  $record = $Ownership.Registry
  $again = Get-TargetOwnership $Target
  if ($again.Status -eq 'NONE' -or $again.Status -eq 'STALE') {
    Write-Info "$label PID $($record.pid) đã kết thúc trước khi dừng; chỉ dọn bản ghi."
    Remove-TargetRegistry $Target
    return
  }
  if ($again.Status -ne 'OWNED' -or [int]$again.Registry.pid -ne [int]$record.pid) { Fail (Get-UnverifiedText $Target $again 'dừng process') 'PROCESS_IDENTITY_UNVERIFIED' }
  $outcome = ''
  try { $outcome = "$(Stop-OwnedProcess ([int]$record.pid) $record.started_utc)" }
  catch { Fail "Không dừng được $labelMid PID $($record.pid): $($_.Exception.Message). Bản ghi được giữ nguyên." 'PROCESS_STOP_FAILED' }
  if ($outcome -eq 'NOT_FOUND' -or $outcome -eq 'REPLACED') {
    $after = Get-TargetOwnership $Target
    if ($after.Status -eq 'NONE' -or $after.Status -eq 'STALE') {
      Write-Info "$label PID $($record.pid) đã kết thúc (PID không còn thuộc process đã ghi); không dừng process nào, chỉ dọn bản ghi."
      Remove-TargetRegistry $Target
      return
    }
    Fail "Không xác nhận được $labelMid PID $($record.pid) đã kết thúc ($($after.Text)). Launcher không dừng process nào khác; bản ghi được giữ nguyên." 'PROCESS_STOP_FAILED'
  }
  if (!(Wait-ProcessGone $record $script:ProcessStopSeconds)) {
    Fail "$label PID $($record.pid) vẫn chạy sau $($script:ProcessStopSeconds) giây. Launcher không dùng cách mạnh hơn và không đụng process khác; bản ghi được giữ nguyên." 'PROCESS_STOP_FAILED'
  }
  Remove-TargetRegistry $Target
}
function Stop-TargetIfOwned($Target,[string]$Why) {
  $ownership = Get-TargetOwnership $Target
  if ($ownership.Status -eq 'UNVERIFIED') { Fail (Get-UnverifiedText $Target $ownership $Why) 'PROCESS_IDENTITY_UNVERIFIED' }
  if ($ownership.Status -ne 'OWNED') { return $false }
  Write-Info "Dừng $(Get-TargetText $Target 'LabelMid' 'backend') do launcher quản lý (PID $($ownership.Registry.pid)) $Why."
  Stop-TargetProcess $Target $ownership
  return $true
}

function Get-BackendUrl([string]$Kind) { return ('http://' + $script:BackendHost + ':' + $script:BackendPort + '/v1/health/' + $Kind) }
function Get-HttpResult([string]$Url) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 3
    return [pscustomobject]@{ Status = [int]$response.StatusCode; Body = "$($response.Content)" }
  } catch {
    if ($_.Exception.Response) { return [pscustomobject]@{ Status = [int]$_.Exception.Response.StatusCode; Body = '' } }
    return [pscustomobject]@{ Status = 0; Body = '' }
  }
}
function Http-Status([string]$Url) { return (Get-HttpResult $Url).Status }
function Test-HealthBody($Result,[string]$Expected) {
  if (!$Result -or [int]$Result.Status -ne 200) { return $false }
  $json = $null
  try { $json = "$($Result.Body)" | ConvertFrom-Json } catch { return $false }
  if (!$json -or !(Test-Property $json 'data') -or !$json.data -or !(Test-Property $json.data 'status')) { return $false }
  return ("$($json.data.status)" -ceq $Expected)
}
function Get-BackendHealth {
  $live = Get-HttpResult (Get-BackendUrl 'live')
  $ready = Get-HttpResult (Get-BackendUrl 'ready')
  return [pscustomobject]@{ LiveOk = (Test-HealthBody $live 'ok'); ReadyOk = (Test-HealthBody $ready 'ready'); LiveStatus = [int]$live.Status; ReadyStatus = [int]$ready.Status }
}
function Get-BackendState {
  $registry = Read-TargetRegistry (Get-BackendTarget)
  if ($registry.State -ne 'OK') { return $null }
  return $registry.Record
}
function Get-OwnedBackendProcess {
  $ownership = Get-TargetOwnership (Get-BackendTarget)
  if ($ownership.Status -ne 'OWNED') { return $null }
  return [pscustomobject]@{ Id = [int]$ownership.Registry.pid; Name = $ownership.Details.Name }
}
function Get-BackendStartArguments { return @('--env-file-if-exists=.env', (ConvertTo-QuotedArgument $script:BackendScript)) }
function Start-BackendProcess([string]$Stdout,[string]$Stderr) {
  $child = Start-Process -FilePath 'node.exe' -ArgumentList (Get-BackendStartArguments) -WorkingDirectory $script:Repo -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr -PassThru -WindowStyle Hidden
  if ($child) { $null = $child.Handle }
  return $child
}
function Wait-Backend($Target,[int]$ExpectedProcessId,[string]$ExpectedStartUtc) {
  $until = [DateTime]::UtcNow.AddSeconds($script:BackendReadySeconds)
  $problem = 'chưa phản hồi'
  $code = 'BACKEND_NOT_READY'
  do {
    $details = $null
    try { $details = Get-ProcessDetails $ExpectedProcessId } catch { $details = $null }
    if (!$details -or !$details.Inspectable -or (ConvertTo-UtcText $details.StartUtc) -cne $ExpectedStartUtc) {
      $problem = "process backend PID $ExpectedProcessId đã thoát sớm"
      $code = 'BACKEND_NOT_READY'
      break
    }
    $port = Get-TargetPortState $Target $ExpectedProcessId
    if ($port.State -eq 'FOREIGN') { $problem = "cổng $($Target.Port) còn do process khác giữ nên không chứng minh được phản hồi là của backend này"; $code = 'PORT_IN_USE' }
    elseif ($port.State -eq 'UNREADABLE') { $problem = "không đọc được process đang giữ cổng $($Target.Port)"; $code = 'PORT_OWNER_UNREADABLE' }
    elseif ($port.State -eq 'FREE') { $problem = "process chưa lắng nghe cổng $($Target.Port)"; $code = 'BACKEND_NOT_READY' }
    else {
      $health = Get-BackendHealth
      if ($health.LiveOk -and $health.ReadyOk) { Write-Ok "Backend live và ready (đúng process PID $ExpectedProcessId giữ cổng): $(Get-BackendUrl 'ready')"; return }
      $problem = "health chưa đúng (live=$($health.LiveStatus) ready=$($health.ReadyStatus), body phải là status ok / ready)"
      $code = 'BACKEND_NOT_READY'
    }
    Start-Sleep -Milliseconds $script:BackendPollMilliseconds
  } while ([DateTime]::UtcNow -lt $until)
  Fail "Backend chưa ready ($problem); xem log trong $script:Logs." $code
}
function Build-BackendArtifact($Target,[string]$Head) {
  Assert-LockHeld 'build backend'
  try { Remove-Item -LiteralPath $Target.ManifestFile -Force -ErrorAction Stop }
  catch {
    if (Test-Path -LiteralPath $Target.ManifestFile) { Fail "Không xóa được manifest cũ trước khi build: $($_.Exception.Message)" 'STATE_WRITE_FAILED' }
  }
  $script:BuildExitCode = 0
  Invoke-InRepo { & npm.cmd run build | Out-Host; $script:BuildExitCode = $LASTEXITCODE }
  if ($script:BuildExitCode -ne 0) {
    Fail "Build backend thất bại (npm.cmd exit $($script:BuildExitCode)). Launcher không ghi manifest hay fingerprint mới; backend đang chạy (nếu có) không bị đụng tới và vẫn là bản cũ." 'APP_BUILD_FAILED'
  }
  if (!(Test-Path -LiteralPath $Target.Script -PathType Leaf)) {
    Fail "Build báo thành công nhưng không có file chạy $($Target.Script); không ghi manifest." 'APP_BUILD_FAILED'
  }
  $fingerprint = $null
  try { $fingerprint = Get-ArtifactFingerprint $Target.ArtifactDir }
  catch { Fail "Không đọc được file build để tính fingerprint: $($_.Exception.Message)" 'ARTIFACT_UNREADABLE' }
  if (!$fingerprint) { Fail 'Thư mục build không có file nào sau khi build; không ghi manifest.' 'APP_BUILD_FAILED' }
  $manifest = Write-BuildManifest $Target $Head $fingerprint
  Write-Ok "Build backend xong: commit $(Format-ShortSha $Head), fingerprint $(Format-ShortFingerprint $fingerprint)"
  return $manifest
}
function Get-RestartReasons($Situation,$Manifest,[string]$Head,$Target=$null) {
  $reasons = New-Object 'Collections.Generic.List[string]'
  $record = $Situation.Ownership.Registry
  if ($Situation.Port.State -ne 'OURS') { $reasons.Add('process không lắng nghe cổng đã ghi') }
  if ($record.source_sha -cne $Manifest.source_sha -or $record.source_sha -cne $Head) {
    $reasons.Add("khác commit (process chạy $(Format-ShortSha $record.source_sha), mã nguồn và artifact mới $(Format-ShortSha $Head))")
  }
  if ($record.build_fingerprint -cne $Manifest.build_fingerprint) {
    $reasons.Add("khác fingerprint artifact (process $(Format-ShortFingerprint $record.build_fingerprint), artifact mới $(Format-ShortFingerprint $Manifest.build_fingerprint))")
  }
  if (!$reasons.Count -and (Get-TargetText $Target 'Kind' 'backend') -eq 'app') {
    $probe = Test-AppRuntime $Target $Manifest
    if (!$probe.Ok) { $reasons.Add("kiểm tra danh tính/health qua cổng HTTPS không đạt ($($probe.Code))") }
  }
  elseif (!$reasons.Count) {
    $health = Get-BackendHealth
    if (!$health.LiveOk -or !$health.ReadyOk) { $reasons.Add("health không đúng (live=$($health.LiveStatus) ready=$($health.ReadyStatus) hoặc body sai)") }
  }
  return @($reasons.ToArray())
}
function Start-NewBackendProcess($Target,$Manifest) {
  Assert-LockHeld 'khởi động backend'
  $label = Get-TargetText $Target 'Label' 'Backend'
  $labelMid = Get-TargetText $Target 'LabelMid' 'backend'
  $startFailedCode = Get-TargetText $Target 'StartFailedCode' 'BACKEND_START_FAILED'
  $notReadyCode = Get-TargetText $Target 'NotReadyCode' 'BACKEND_NOT_READY'
  $port = Get-TargetPortState $Target 0
  if ($port.State -eq 'UNREADABLE') { Fail "Không đọc được process đang lắng nghe cổng $($Target.Port); không khởi động $labelMid." 'PORT_OWNER_UNREADABLE' }
  if ($port.State -ne 'FREE') { Fail (Get-PortInUseText $Target $port) 'PORT_IN_USE' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $prefix = Get-TargetText $Target 'LogPrefix' 'backend'
  $stdout = Join-Path $script:Logs "$prefix-$stamp.log"
  $stderr = Join-Path $script:Logs "$prefix-$stamp.err.log"
  $process = $null
  try { $process = Start-TargetChild $Target $stdout $stderr }
  catch { Fail "Không khởi động được ${labelMid}: $($_.Exception.Message)" $startFailedCode }
  if (!$process -or !$process.Id) { Fail "Không khởi động được $labelMid (không có process trả về)." $startFailedCode }
  $startedProcessId = [int]$process.Id
  $ownStartUtc = $null
  try { $ownStartUtc = ConvertTo-UtcText $process.StartTime.ToUniversalTime().ToString('o') } catch { $ownStartUtc = $null }
  $details = $null
  try { $details = Get-ProcessDetails $startedProcessId } catch { $details = $null }
  $problem = ''
  if (!$ownStartUtc) { $problem = 'không đọc được giờ khởi động của process vừa tạo' }
  elseif (!$details -or !$details.Inspectable) { $problem = 'process vừa khởi động đã thoát hoặc không kiểm tra được' }
  elseif ((ConvertTo-UtcText $details.StartUtc) -cne $ownStartUtc) { $problem = 'process vừa tạo đã thoát và PID hiện thuộc process khác (không đụng tới process đó)' }
  elseif (!(Test-ProcessMatchesTarget $details $Target)) { $problem = 'process vừa khởi động không phải node chạy script build của checkout này' }
  if ($problem) {
    Stop-StartedChild $process
    Fail "$label vừa khởi động không xác minh được ($problem); chỉ process do launcher vừa tạo (nếu còn chạy) bị dừng. Xem log trong $script:Logs." $notReadyCode
  }
  try { Write-TargetRegistry $Target $details $Manifest $stdout $stderr }
  catch {
    $writeError = $_
    Stop-StartedChild $process
    throw $writeError
  }
  Wait-TargetReady $Target $Manifest $startedProcessId (ConvertTo-UtcText $details.StartUtc)
  Write-Ok "$label do launcher quản lý đã sẵn sàng và được xác minh: PID $startedProcessId, commit $(Format-ShortSha $Manifest.source_sha), fingerprint $(Format-ShortFingerprint $Manifest.build_fingerprint)"
}
function Start-OrReuseBackend($Target,$Manifest,[string]$Head) {
  $label = Get-TargetText $Target 'Label' 'Backend'
  $situation = Get-TargetSituation $Target (Get-TargetText $Target 'Action' 'khởi động backend')
  $ownership = $situation.Ownership
  if ($ownership.Status -eq 'OWNED') {
    $reasons = @(Get-RestartReasons $situation $Manifest $Head $Target)
    if (!$reasons.Count) {
      Write-Ok "$label do launcher quản lý đang chạy đúng bản (PID $($ownership.Registry.pid), commit $(Format-ShortSha $Head), fingerprint $(Format-ShortFingerprint $Manifest.build_fingerprint)); dùng lại, không mở thêm bản thứ hai."
      return
    }
    Write-Info "$label đang chạy (PID $($ownership.Registry.pid)) không khớp bản mong đợi: $($reasons -join '; '). Dừng đúng process do launcher quản lý rồi khởi động lại."
    Stop-TargetProcess $Target $ownership
  }
  Start-NewBackendProcess $Target $Manifest
}
$script:AppReadySeconds = 30
$script:AppPollMilliseconds = 500
function Get-AppTarget([string]$AppId) {
  $entry = $script:AppCatalog[$AppId]
  if (!$entry -or $entry.Launch -ne 'client') { Fail "Ứng dụng $AppId không có máy chủ HTTPS do launcher quản lý." 'APP_UNKNOWN' }
  $dist = Join-Path (Join-Path (Join-Path $script:Repo 'apps') $entry.Key) 'dist'
  return [pscustomobject]@{
    Kind = 'app'
    AppId = $entry.Key
    Name = $entry.Short
    Label = $entry.Short
    LabelMid = $entry.Short
    Noun = "máy chủ HTTPS $($entry.Short)"
    Action = "khởi động $($entry.Short)"
    RegistryName = "$($entry.Key).json"
    LogPrefix = $entry.Key
    StartFailedCode = 'APP_START_FAILED'
    NotReadyCode = 'APP_START_FAILED'
    BuildScript = $entry.BuildScript
    Host = '127.0.0.1'
    Port = ([Uri]$entry.Url).Port
    Script = (Join-Path (Join-Path $script:Repo 'scripts') ([IO.Path]::GetFileName($entry.Runtime)))
    ArtifactDir = $dist
    ManifestFile = (Join-Path $dist 'build-manifest.json')
    RegistryFile = (Join-Path $script:StateDir "$($entry.Key).json")
  }
}
function Invoke-ClientCheck([string[]]$Arguments) {
  $checker = Join-Path (Join-Path $script:Repo 'scripts') 'client-web-check.mjs'
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $lines = @()
  try {
    Push-Location -LiteralPath $script:Repo
    try { $lines = @(& node.exe $checker @Arguments 2>&1) } finally { Pop-Location }
  } catch { $lines = @() }
  finally { $ErrorActionPreference = $previous }
  $json = $null
  foreach ($line in @($lines | ForEach-Object { "$_" } | Where-Object { $_.StartsWith('{') })) { try { $json = $line | ConvertFrom-Json } catch { } }
  if (!$json -or !(Test-Property $json 'ok') -or !(Test-Property $json 'code')) {
    return [pscustomobject]@{ Ok = $false; Code = 'CHECK_UNAVAILABLE'; Message = 'không đọc được kết quả của scripts/client-web-check.mjs' }
  }
  return [pscustomobject]@{ Ok = ($json.ok -eq $true); Code = "$($json.code)"; Message = "$($json.message)" }
}
function Get-CertificateFailCode([string]$Code) {
  if ($Code -in @('TLS_CERT_MISSING', 'TLS_KEY_MISSING')) { return 'APP_CERT_MISSING' }
  if ($Code -eq 'TLS_CERT_EXPIRED') { return 'APP_CERT_EXPIRED' }
  if ($Code -eq 'TLS_CERT_SAN_MISMATCH') { return 'APP_CERT_SAN_MISMATCH' }
  return 'APP_CERT_INVALID'
}
function Assert-AppCertificate {
  $check = Invoke-ClientCheck @('cert')
  if ($check.Ok) { return }
  Fail ("Chứng chỉ HTTPS local chưa dùng được ($($check.Code)): $($check.Message). Launcher không tự tạo hay cài chứng chỉ và không tắt kiểm tra TLS. Hãy làm một lần theo ops\runbooks\local-https-runtime.md rồi chạy lại. Chưa làm gì: không cập nhật mã, không bật database hoặc backend, không mở trình duyệt.") (Get-CertificateFailCode $check.Code)
}
function Test-AppRuntime($Target,$Manifest) {
  return (Invoke-ClientCheck @('probe', '--app', [string]$Target.AppId, '--port', [string]$Target.Port, '--expect-sha', [string]$Manifest.source_sha, '--expect-fingerprint', [string]$Manifest.build_fingerprint))
}
function Get-ProbeFailCode([string]$Code) {
  if ($Code -eq 'TLS_PIN_MISMATCH') { return 'APP_TLS_MISMATCH' }
  if ($Code -eq 'PROBE_IDENTITY_MISMATCH') { return 'APP_IDENTITY_MISMATCH' }
  if ($Code -eq 'HEALTH_NOT_READY') { return 'BACKEND_NOT_READY' }
  if ($Code -eq 'HEALTH_FAILED') { return 'APP_HEALTH_FAILED' }
  if ($Code -eq 'ADMIN_AUTH_UNAVAILABLE') { return 'ADMIN_AUTH_UNAVAILABLE' }
  return 'APP_START_FAILED'
}
function Start-AppProcess($Target,[string]$Stdout,[string]$Stderr) {
  $child = Start-Process -FilePath 'node.exe' -ArgumentList @((ConvertTo-QuotedArgument $Target.Script)) -WorkingDirectory $script:Repo -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr -PassThru -WindowStyle Hidden
  if ($child) { $null = $child.Handle }
  return $child
}
function Start-TargetChild($Target,[string]$Stdout,[string]$Stderr) {
  if ((Get-TargetText $Target 'Kind' 'backend') -eq 'app') { return (Start-AppProcess $Target $Stdout $Stderr) }
  return (Start-BackendProcess $Stdout $Stderr)
}
function Wait-TargetReady($Target,$Manifest,[int]$ExpectedProcessId,[string]$ExpectedStartUtc) {
  if ((Get-TargetText $Target 'Kind' 'backend') -eq 'app') { Wait-App $Target $Manifest $ExpectedProcessId $ExpectedStartUtc; return }
  Wait-Backend $Target $ExpectedProcessId $ExpectedStartUtc
}
function Wait-App($Target,$Manifest,[int]$ExpectedProcessId,[string]$ExpectedStartUtc) {
  $until = [DateTime]::UtcNow.AddSeconds($script:AppReadySeconds)
  $problem = 'chưa phản hồi'
  $code = 'APP_START_FAILED'
  do {
    $details = $null
    try { $details = Get-ProcessDetails $ExpectedProcessId } catch { $details = $null }
    if (!$details -or !$details.Inspectable -or (ConvertTo-UtcText $details.StartUtc) -cne $ExpectedStartUtc) {
      $problem = "process $($Target.Label) PID $ExpectedProcessId đã thoát sớm (xem log trong $script:Logs; lỗi chứng chỉ hay cổng bận được ghi ở tệp .err.log)"
      $code = 'APP_START_FAILED'
      break
    }
    $port = Get-TargetPortState $Target $ExpectedProcessId
    if ($port.State -eq 'FOREIGN') { $problem = "cổng $($Target.Port) còn do process khác giữ nên không chứng minh được phản hồi là của $($Target.Label) này"; $code = 'PORT_IN_USE' }
    elseif ($port.State -eq 'UNREADABLE') { $problem = "không đọc được process đang giữ cổng $($Target.Port)"; $code = 'PORT_OWNER_UNREADABLE' }
    elseif ($port.State -eq 'FREE') { $problem = "process chưa lắng nghe cổng $($Target.Port)"; $code = 'APP_START_FAILED' }
    else {
      $probe = Test-AppRuntime $Target $Manifest
      if ($probe.Ok) { Write-Ok "$($Target.Label) sẵn sàng (đúng process PID $ExpectedProcessId giữ cổng, đúng ứng dụng và bản build, health của backend đi qua cổng HTTPS): https://localhost:$($Target.Port)"; return }
      $problem = "$($probe.Code): $($probe.Message)"
      $code = Get-ProbeFailCode $probe.Code
      if ($probe.Code -in @('TLS_PIN_MISMATCH', 'PROBE_IDENTITY_MISMATCH')) { break }
      if ($probe.Code -eq 'ADMIN_AUTH_UNAVAILABLE') { $problem += '; backend đang chạy chưa bật đăng nhập Admin - hãy chạy 11Ship-Stop.cmd rồi 11Ship-Admin.cmd để backend đọc lại .env'; break }
    }
    Start-Sleep -Milliseconds $script:AppPollMilliseconds
  } while ([DateTime]::UtcNow -lt $until)
  Fail "$($Target.Label) chưa sẵn sàng ($problem); xem log trong $script:Logs." $code
}
function Build-AppArtifact($Target,[string]$Head) {
  Assert-LockHeld 'build ứng dụng'
  try { Remove-Item -LiteralPath $Target.ManifestFile -Force -ErrorAction Stop }
  catch {
    if (Test-Path -LiteralPath $Target.ManifestFile) { Fail "Không xóa được manifest cũ trước khi build: $($_.Exception.Message)" 'STATE_WRITE_FAILED' }
  }
  $script:BuildExitCode = 0
  Invoke-InRepo { & npm.cmd run $Target.BuildScript | Out-Host; $script:BuildExitCode = $LASTEXITCODE }
  if ($script:BuildExitCode -ne 0) {
    Fail "Build $($Target.Label) thất bại (npm.cmd exit $($script:BuildExitCode)). Launcher không dùng manifest cũ; $($Target.Label) đang chạy (nếu có) không bị đụng tới và vẫn là bản cũ." 'APP_BUILD_FAILED'
  }
  if (!(Test-Path -LiteralPath $Target.Script -PathType Leaf)) {
    Fail "Không có file chạy $($Target.Script); không thể khởi động $($Target.Label)." 'APP_BUILD_FAILED'
  }
  $state = $null
  try { $state = Get-ArtifactState $Target }
  catch { Fail "Không đọc được bản build $($Target.Label) để xác minh: $($_.Exception.Message)" 'ARTIFACT_UNREADABLE' }
  if ($state.State -ne 'OK') { Fail "Build $($Target.Label) không cho ra manifest dùng được: $($state.Text)." 'APP_BUILD_FAILED' }
  if ($state.Manifest.source_sha -cne $Head) { Fail "Manifest của build $($Target.Label) ghi commit $(Format-ShortSha $state.Manifest.source_sha) nhưng mã nguồn đang ở $(Format-ShortSha $Head); không chạy bản build không rõ nguồn." 'APP_BUILD_FAILED' }
  Write-Ok "Build $($Target.Label) xong: commit $(Format-ShortSha $Head), fingerprint $(Format-ShortFingerprint $state.Manifest.build_fingerprint)"
  return $state.Manifest
}
function Open-AppBrowser($Entry) {
  if ($env:SHIP11_NO_BROWSER -eq '1') { Write-Info "Không mở trình duyệt (SHIP11_NO_BROWSER=1). Địa chỉ: $($Entry.Url)"; return }
  try { Start-Process $Entry.Url }
  catch { Write-WarnLine "Không mở được trình duyệt tự động ($($_.Exception.Message)). Hãy mở $($Entry.Url) bằng tay." }
}
function Open-ClientApp([string]$AppId) {
  Assert-Tools
  Assert-AppCertificate
  if ($AppId -eq 'Admin') { Assert-AdminEnv }
  Use-LaunchLock 'app' { Open-ClientAppLocked $AppId }
}
function Open-ClientAppLocked([string]$AppId) {
  $entry = $script:AppCatalog[$AppId]
  $target = Get-AppTarget $AppId
  Ensure-Dirs
  $null = Get-TargetSituation $target $target.Action
  Write-Info "Mở $($entry.Name): bật database và backend, build rồi chạy máy chủ HTTPS $($entry.Url)."
  if ($AppId -eq 'Admin') { Start-LauncherLocked { Initialize-AdminAuth } } else { Start-LauncherLocked }
  $head = Get-HeadSha
  $manifest = Build-AppArtifact $target $head
  Start-OrReuseBackend $target $manifest $head
  Write-Ok "$($entry.Name) đã sẵn sàng tại $($entry.Url)."
  Open-AppBrowser $entry
}
$script:AdminOrigin = 'https://localhost:8443'
function Get-AdminEnvProblems($EnvMap) {
  $problems = New-Object 'Collections.Generic.List[string]'
  if ("$($EnvMap['ADMIN_AUTH_ENABLED'])".Trim() -cne 'true') { $problems.Add('ADMIN_AUTH_ENABLED (phải là true)') }
  $origins = $null
  try { $origins = @("$($EnvMap['ADMIN_AUTH_ALLOWED_ORIGINS'])" | ConvertFrom-Json) } catch { $origins = $null }
  if ($null -eq $origins -or $origins.Count -ne 1 -or "$($origins[0])" -cne $script:AdminOrigin) { $problems.Add("ADMIN_AUTH_ALLOWED_ORIGINS (phải đúng một origin: [`"$script:AdminOrigin`"])") }
  if ($EnvMap.ContainsKey('ADMIN_AUTH_TRUSTED_PROXY_IPS') -and "$($EnvMap['ADMIN_AUTH_TRUSTED_PROXY_IPS'])".Trim() -cne '[]') { $problems.Add('ADMIN_AUTH_TRUSTED_PROXY_IPS (phải là [] - front local không dùng proxy tin cậy)') }
  $key = $null
  try { $key = [Convert]::FromBase64String("$($EnvMap['ADMIN_RATE_LIMIT_HMAC_KEY'])".Trim()) } catch { $key = $null }
  if ($null -eq $key -or $key.Length -ne 32) { $problems.Add('ADMIN_RATE_LIMIT_HMAC_KEY (base64 của đúng 32 byte ngẫu nhiên)') }
  if ([string]::IsNullOrWhiteSpace("$($EnvMap['ADMIN_RATE_LIMIT_KEY_ID'])")) { $problems.Add('ADMIN_RATE_LIMIT_KEY_ID (ví dụ local-limiter-1)') }
  return @($problems.ToArray())
}
function Assert-AdminEnv {
  $problems = @(Get-AdminEnvProblems (Read-DotEnvNames))
  if (!$problems.Count) { return }
  $nl = [Environment]::NewLine
  $lines = @($problems | ForEach-Object { "  - $_" }) -join $nl
  Fail ("Web Admin: .env chưa có cấu hình đăng nhập Admin cho $script:AdminOrigin. Cần sửa:$nl$lines${nl}Thêm vào .env (launcher không tự ghi .env; không commit file này):$nl  ADMIN_AUTH_ENABLED=true$nl  ADMIN_AUTH_ALLOWED_ORIGINS=[`"$script:AdminOrigin`"]$nl  ADMIN_AUTH_TRUSTED_PROXY_IPS=[]$nl  ADMIN_RATE_LIMIT_HMAC_KEY=<base64 của 32 byte ngẫu nhiên>$nl  ADMIN_RATE_LIMIT_KEY_ID=local-limiter-1${nl}Sinh khóa: node -e `"console.log(require('crypto').randomBytes(32).toString('base64'))`"${nl}Chưa làm gì: không cập nhật mã, không bật database hoặc backend, không mở trình duyệt.") 'ADMIN_ENV_INVALID'
}
function Invoke-AdminCli([string]$ScriptName,[string]$StdinText='') {
  $scriptPath = Join-Path (Join-Path $script:Repo 'scripts') $ScriptName
  if (!(Test-Path -LiteralPath $scriptPath -PathType Leaf)) { Fail "Thiếu $scriptPath." 'APP_RUNTIME_MISSING' }
  $previous = $ErrorActionPreference
  $previousEncoding = $OutputEncoding
  $ErrorActionPreference = 'Continue'
  $lines = @()
  $code = 1
  try {
    $OutputEncoding = New-Object Text.UTF8Encoding($false)
    Push-Location -LiteralPath $script:Repo
    try {
      if ($StdinText) { $lines = @($StdinText | & node.exe '--env-file=.env' $scriptPath 2>&1) }
      else { $lines = @(& node.exe '--env-file=.env' $scriptPath 2>&1) }
      $code = $LASTEXITCODE
    } finally { Pop-Location }
  } catch { $lines = @(); $code = 1 }
  finally { $OutputEncoding = $previousEncoding; $ErrorActionPreference = $previous }
  $text = Protect-Text ((@($lines | ForEach-Object { "$_" }) -join ' ').Trim()) (Get-KnownSecrets)
  return [pscustomobject]@{ ExitCode = $code; Text = $text }
}
function Get-AdminCliOutcome([string]$Text,[string]$Program) {
  $m = [regex]::Match("$Text", '(^|\s)' + [regex]::Escape($Program) + ':\s*(created|unchanged)(\s|$)')
  if ($m.Success) { return $m.Groups[2].Value }
  return $null
}
function ConvertFrom-SecureStringPlain([Security.SecureString]$Secure) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
function Read-SystemPhone { return "$(Read-Host 'Số điện thoại tài khoản SYSTEM')".Trim() }
function Read-SystemPassword([string]$Prompt) { return (Read-Host $Prompt -AsSecureString) }
function New-SystemAccount {
  $nl = [Environment]::NewLine
  if (Test-InputRedirected) {
    Fail "DB DEV chưa có tài khoản SYSTEM và launcher không thể hỏi số điện thoại/mật khẩu khi đầu vào bị chuyển hướng.${nl}Hãy chạy lại 11Ship-Admin.cmd bằng cách bấm đúp (cửa sổ thường) để nhập; hoặc chạy thủ công theo ops\runbooks\local-https-runtime.md." 'ADMIN_SYSTEM_MISSING'
  }
  if (!(Confirm-Step 'DB DEV chưa có tài khoản SYSTEM (quản trị cao nhất). Tạo bây giờ?')) {
    Fail 'Không có tài khoản SYSTEM thì không đăng nhập Web Admin được. Chưa tạo gì; chạy lại 11Ship-Admin.cmd khi sẵn sàng.' 'ADMIN_SYSTEM_MISSING'
  }
  $phone = Read-SystemPhone
  $first = Read-SystemPassword 'Mật khẩu (không hiện khi gõ)'
  $second = Read-SystemPassword 'Nhập lại mật khẩu'
  $password = ConvertFrom-SecureStringPlain $first
  $again = ConvertFrom-SecureStringPlain $second
  if ([string]::IsNullOrEmpty($phone) -or [string]::IsNullOrEmpty($password)) { Fail 'Cần nhập cả số điện thoại và mật khẩu.' 'ADMIN_SYSTEM_INPUT_INVALID' }
  if ($password -cne $again) { Fail 'Hai lần nhập mật khẩu không giống nhau. Chưa tạo gì.' 'ADMIN_SYSTEM_INPUT_INVALID' }
  $script:ExtraSecrets = @($script:ExtraSecrets + @($password))
  $json = ([ordered]@{ phone = $phone; password = $password } | ConvertTo-Json -Compress)
  $result = $null
  try { $result = Invoke-AdminCli 'admin-auth-bootstrap-system.js' $json }
  finally { $json = $null; $password = $null; $again = $null; $first = $null; $second = $null }
  $outcome = Get-AdminCliOutcome $result.Text 'admin-auth:bootstrap-system'
  if ($result.ExitCode -ne 0 -or !$outcome) {
    Fail "Không tạo được tài khoản SYSTEM ($($result.Text)). Chạy lại 11Ship-Admin.cmd để nhập lại; số điện thoại và mật khẩu không được lưu ở đâu cả." 'ADMIN_SYSTEM_BOOTSTRAP_FAILED'
  }
  Write-Ok "Tài khoản SYSTEM: $outcome (mật khẩu không được ghi vào log hay tệp nào)"
}
function Initialize-AdminAuth {
  $limit = Invoke-AdminCli 'admin-auth-init-limit-config.js'
  $outcome = Get-AdminCliOutcome $limit.Text 'admin-auth:init-limit-config'
  if ($limit.ExitCode -ne 0 -or !$outcome) {
    Fail "Không khởi tạo được cấu hình giới hạn đăng nhập Admin ($($limit.Text)). Kiểm tra ADMIN_RATE_LIMIT_HMAC_KEY/ADMIN_RATE_LIMIT_KEY_ID trong .env: nếu đã đổi khóa sau lần khởi tạo đầu thì DB DEV đang giữ khóa cũ." 'ADMIN_LIMIT_CONFIG_FAILED'
  }
  Write-Ok "Cấu hình giới hạn đăng nhập Admin: $outcome"
  $count = Invoke-DevSql "SELECT count(*) FROM app.admin_memberships WHERE admin_role = 'SYSTEM'"
  if ($null -eq $count) { Fail 'Không đọc được bảng quản trị của DB DEV (app.admin_memberships); migration đã áp dụng chưa?' 'ADMIN_STATE_UNAVAILABLE' }
  if ("$count".Trim() -cne '0') { Write-Ok 'Tài khoản SYSTEM đã có trong DB DEV: giữ nguyên, không tạo lại và không đổi mật khẩu.'; return }
  New-SystemAccount
}
function Get-AppStatusLines([string]$Head) {
  $lines = New-Object 'Collections.Generic.List[string]'
  foreach ($appId in @('Admin', 'Food', 'Ship')) {
    $entry = $script:AppCatalog[$appId]
    $text = ''
    try {
      $target = Get-AppTarget $appId
      $ownership = Get-TargetOwnership $target
      if ($ownership.Status -eq 'OWNED') {
        $record = $ownership.Registry
        $port = Get-TargetPortState $target ([int]$record.pid)
        $portText = if ($port.State -eq 'OURS') { 'đúng process của launcher' } else { "cổng ở trạng thái $($port.State)" }
        $text = "đang chạy, PID $($record.pid), commit $(Format-ShortSha $record.source_sha), fingerprint $(Format-ShortFingerprint $record.build_fingerprint); cổng $($target.Port): $portText"
        if ($record.source_sha -cne $Head) { $text += " - KHÁC HEAD ($(Format-ShortSha $Head)): mở lại ứng dụng để build và khởi động lại" }
      }
      elseif ($ownership.Status -eq 'UNVERIFIED') { $text = "KHÔNG XÁC MINH ĐƯỢC (mã PROCESS_IDENTITY_UNVERIFIED) - $($ownership.Text)" }
      elseif ($ownership.Status -eq 'STALE') { $text = "bản ghi cũ - $($ownership.Text)" }
      else { $text = 'chưa chạy bằng launcher' }
    } catch { $text = "không kiểm tra được ($($_.Exception.Message))" }
    $lines.Add("$($entry.Short) - $($entry.Url): $text")
  }
  return @($lines.ToArray())
}
function Stop-AppTarget([string]$AppId) {
  $target = Get-AppTarget $AppId
  $ownership = Get-TargetOwnership $target
  if ($ownership.Status -eq 'UNVERIFIED') { Fail (Get-UnverifiedText $target $ownership "dừng $($target.Label)") 'PROCESS_IDENTITY_UNVERIFIED' }
  if ($ownership.Status -eq 'OWNED') { Stop-TargetProcess $target $ownership; Write-Ok "Đã dừng đúng $($target.Label) do launcher quản lý (đã xác minh PID, giờ khởi động, node và script)" }
  elseif ($ownership.Status -eq 'STALE') { Write-WarnLine "Bản ghi $($target.Label) cũ ($($ownership.Text)); không dừng process nào, chỉ dọn bản ghi."; Remove-TargetRegistry $target }
}
function Write-BackendUpdateNotice([string]$Head) {
  $target = Get-BackendTarget
  $ownership = Get-TargetOwnership $target
  if ($ownership.Status -eq 'UNVERIFIED') {
    Write-WarnLine "PROCESS_IDENTITY_UNVERIFIED: không xác minh được backend đang chạy ($($ownership.Text)). Update không đụng tới process nào; xem runbook trước khi chạy Start."
    return $false
  }
  if ($ownership.Status -ne 'OWNED') { return $false }
  $record = $ownership.Registry
  if ($record.source_sha -ceq $Head) {
    Write-Info "Backend do launcher quản lý (PID $($record.pid)) chạy artifact build từ đúng commit $(Format-ShortSha $Head). Update không build lại hay khởi động lại; Start sẽ xác minh lại artifact và process."
    return $false
  }
  Write-WarnLine "BACKEND_RUNNING_OLD_VERSION: mã nguồn đã ở commit $(Format-ShortSha $Head) nhưng backend do launcher quản lý (PID $($record.pid)) vẫn chạy artifact build từ commit $(Format-ShortSha $record.source_sha) (fingerprint $(Format-ShortFingerprint $record.build_fingerprint)). Update chỉ cập nhật mã nguồn và dependency, không build lại hay khởi động lại process. Hãy chạy Start: launcher sẽ build, xác minh rồi chỉ khởi động lại đúng process này."
  return $true
}
function Get-BackendIdentityLines([string]$Head) {
  $lines = New-Object 'Collections.Generic.List[string]'
  $target = Get-BackendTarget
  $lines.Add("Backend - nguồn (HEAD): $Head")
  $artifact = $null
  try { $artifact = Get-ArtifactState $target }
  catch { $artifact = [pscustomobject]@{ State = 'UNREADABLE'; Manifest = $null; Text = "không đọc được ($($_.Exception.Message))" } }
  if ($artifact.State -eq 'OK') {
    $text = "OK - build từ commit $(Format-ShortSha $artifact.Manifest.source_sha), fingerprint $(Format-ShortFingerprint $artifact.Manifest.build_fingerprint)"
    if ($artifact.Manifest.source_sha -cne $Head) { $text += " - KHÁC HEAD ($(Format-ShortSha $Head)): artifact cũ so với mã nguồn, Start sẽ build lại" }
  } else { $text = "$($artifact.State) - $($artifact.Text)" }
  $lines.Add("Backend - artifact: $text")
  $ownership = $null
  try { $ownership = Get-TargetOwnership $target }
  catch { $ownership = New-Ownership 'UNVERIFIED' "không kiểm tra được ($($_.Exception.Message))" $null $null }
  $ownerProcessId = 0
  if ($ownership.Status -eq 'OWNED') {
    $ownerProcessId = [int]$ownership.Registry.pid
    $record = $ownership.Registry
    $text = "do launcher quản lý, PID $($record.pid), commit $(Format-ShortSha $record.source_sha), fingerprint $(Format-ShortFingerprint $record.build_fingerprint)"
    if ($artifact.State -eq 'OK' -and $record.source_sha -ceq $artifact.Manifest.source_sha -and $record.build_fingerprint -ceq $artifact.Manifest.build_fingerprint -and $record.source_sha -ceq $Head) { $text += ' - KHỚP artifact và mã nguồn hiện tại' }
    else { $text += ' - KHÁC artifact hoặc mã nguồn hiện tại: Start sẽ build, xác minh rồi restart đúng process này' }
  }
  elseif ($ownership.Status -eq 'UNVERIFIED') { $text = "KHÔNG XÁC MINH ĐƯỢC (mã PROCESS_IDENTITY_UNVERIFIED) - $($ownership.Text); launcher sẽ không dừng, thay hay chạy gì" }
  elseif ($ownership.Status -eq 'STALE') { $text = "bản ghi cũ - $($ownership.Text); Start sẽ thay" }
  else { $text = 'không có process do launcher quản lý' }
  $lines.Add("Backend - process: $text")
  $port = Get-TargetPortState $target $ownerProcessId
  if ($port.State -eq 'FREE') { $text = 'trống' }
  elseif ($port.State -eq 'OURS') { $text = "đúng process của launcher (PID $ownerProcessId)" }
  elseif ($port.State -eq 'FOREIGN') { $text = "đang do process KHÔNG thuộc launcher chiếm (PID $($port.Foreign -join ', ')); launcher sẽ từ chối với PORT_IN_USE, kể cả khi nó trả HTTP 200" }
  else { $text = 'không đọc được process đang giữ cổng (PORT_OWNER_UNREADABLE)' }
  $lines.Add("Backend - cổng $($target.Port): $text")
  return @($lines.ToArray())
}
function Test-InputRedirected { try { return [Console]::IsInputRedirected } catch { return $true } }
function Test-OutputRedirected { try { return [Console]::IsOutputRedirected } catch { return $true } }
function Confirm-Step([string]$Prompt) {
  if ($Yes) { return $true }
  return ("$(Read-Host "$Prompt [y/N]")".Trim() -match '^(y|yes)$')
}

function Get-DependencyState {
  if (!(Test-Path -LiteralPath (Join-Path $script:Repo 'node_modules'))) { return 'missing' }
  if (!(Test-Path -LiteralPath $script:InstallState)) { return 'unrecorded' }
  $saved = "$(Get-Content -Raw -LiteralPath $script:InstallState)".Trim()
  if ($saved -ne (File-HashOrEmpty (Join-Path $script:Repo 'package-lock.json'))) { return 'changed' }
  return 'ok'
}
function Ensure-Dependencies { Use-LaunchLock 'dependencies' { Ensure-DependenciesLocked } }
function Ensure-DependenciesLocked {
  $state = Get-DependencyState
  if (!$ForceDependencies -and $state -eq 'ok') { Write-Ok 'Dependency khớp lockfile đã ghi nhận'; return }
  $reason = if ($ForceDependencies) { 'Owner yêu cầu -ForceDependencies' }
    elseif ($state -eq 'missing') { 'chưa có node_modules' }
    elseif ($state -eq 'unrecorded') { 'launcher chưa ghi nhận lần cài nào (lần chạy đầu)' }
    else { 'package-lock.json khác lần cài đã ghi nhận' }
  Write-Info "Cài dependency đúng lockfile (npm ci) vì $reason..."
  Invoke-InRepo { Run 'npm.cmd' @('ci') }
  Set-Content -NoNewline -Encoding ascii -LiteralPath $script:InstallState -Value (File-HashOrEmpty (Join-Path $script:Repo 'package-lock.json'))
  Write-Ok 'Đã cài dependency và ghi nhận lockfile'
}

function Get-MigrationFiles {
  $dir = Join-Path $script:Repo 'database\migrations'
  if (!(Test-Path -LiteralPath $dir)) { return @() }
  return @(Get-ChildItem -LiteralPath $dir -File -Filter '*.sql' | ForEach-Object { $_.BaseName } | Sort-Object)
}
function Invoke-DevSql([string]$Sql) {
  return Capture 'docker.exe' @('exec','ship11-db-dev','psql','-X','-A','-t','-v','ON_ERROR_STOP=1','-U','ship11_dev','-d','ship11_dev','-c',$Sql)
}
function Get-AppliedMigrations {
  $exists = Invoke-DevSql "SELECT to_regclass('public.pgmigrations') IS NOT NULL"
  if ($exists -eq $null) { Fail 'Không đọc được trạng thái migration từ DB DEV (ship11-db-dev).' 'MIGRATION_STATE_UNAVAILABLE' }
  if ($exists -ne 't') { return @() }
  $names = Invoke-DevSql 'SELECT name FROM public.pgmigrations ORDER BY id'
  if ($names -eq $null) { Fail 'Không đọc được danh sách migration đã áp dụng từ DB DEV.' 'MIGRATION_STATE_UNAVAILABLE' }
  return @($names -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
function Get-MigrationPlan {
  $files = @(Get-MigrationFiles)
  $applied = @(Get-AppliedMigrations)
  return [pscustomobject]@{
    Files = $files
    Applied = $applied
    Pending = @($files | Where-Object { $applied -notcontains $_ })
    Unknown = @($applied | Where-Object { $files -notcontains $_ })
  }
}
function Confirm-DevMigrations([scriptblock]$BeforeApply) { Use-LaunchLock 'migration' { Confirm-DevMigrationsLocked $BeforeApply } }
function Confirm-DevMigrationsLocked([scriptblock]$BeforeApply) {
  $plan = Get-MigrationPlan
  if ($plan.Unknown.Count) { Write-WarnLine "DB DEV có $($plan.Unknown.Count) migration không có trong mã nguồn hiện tại. Launcher không sửa hoặc xóa dữ liệu." }
  if (!$plan.Pending.Count) { Write-Ok "DB DEV đã áp dụng đủ $($plan.Files.Count) migration (kiểm tra trực tiếp trong PostgreSQL)"; return }
  Write-WarnLine "DB DEV còn $($plan.Pending.Count)/$($plan.Files.Count) migration chưa áp dụng:"
  foreach ($name in $plan.Pending) { Write-Host "    - $name" }
  $sha = Capture 'git.exe' @('-C',$script:Repo,'rev-parse','--short','HEAD')
  Write-Info "Đích: DEV local — database=ship11_dev user=ship11_dev host=127.0.0.1:5432 (mật khẩu được ẩn); commit=$sha"
  if (!(Confirm-Step 'Áp dụng các migration trên vào ship11_dev local?')) { Fail 'Đã hủy trước khi chạy backend vì migration DEV chưa được xác nhận.' 'MIGRATION_DECLINED' }
  if ($BeforeApply) { & $BeforeApply }
  Invoke-WithEnv @{ APP_ENV=$null; NODE_ENV=$null; DATABASE_URL=$null } { Invoke-InRepo { Run 'npm.cmd' @('run','db:migrate') } }
  $after = Get-MigrationPlan
  if ($after.Pending.Count) { Fail "Sau khi chạy migration, DB DEV vẫn còn $($after.Pending.Count) migration chưa áp dụng." 'MIGRATION_INCOMPLETE' }
  Write-Ok 'Đã áp dụng migration vào DB DEV'
}

function ConvertTo-UriComponent([string]$Value) {
  $sb = New-Object Text.StringBuilder
  foreach ($b in [Text.Encoding]::UTF8.GetBytes("$Value")) {
    if (($b -ge 48 -and $b -le 57) -or ($b -ge 65 -and $b -le 90) -or ($b -ge 97 -and $b -le 122) -or $b -eq 45 -or $b -eq 46 -or $b -eq 95 -or $b -eq 126) { [void]$sb.Append([char]$b) }
    else { [void]$sb.Append('%' + $b.ToString('X2')) }
  }
  return $sb.ToString()
}
function Assert-TestDatabaseUrl([string]$Url,[string]$Password) {
  $m = [regex]::Match("$Url", '^postgres://ship11_test:([A-Za-z0-9\-._~%]*)@127\.0\.0\.1:5433/ship11_test$')
  $decoded = $null
  if ($m.Success) { try { $decoded = [Uri]::UnescapeDataString($m.Groups[1].Value) } catch { } }
  if (!$m.Success -or $decoded -cne $Password) { Fail 'Guard TEST từ chối database đích: chỉ chấp nhận ship11_test@127.0.0.1:5433/ship11_test.' 'TEST_TARGET_GUARD' }
}
function New-TestDatabaseUrl([string]$Password) {
  $url = 'postgres://ship11_test:' + (ConvertTo-UriComponent $Password) + '@127.0.0.1:5433/ship11_test'
  Assert-TestDatabaseUrl $url $Password
  return $url
}
function Get-ContainerEnv([string]$Name) {
  $raw = Capture 'docker.exe' @('inspect','--format','{{range .Config.Env}}{{println .}}{{end}}',$Name)
  if ($raw -eq $null) { Fail "Không đọc được cấu hình container $Name." 'CONTAINER_INSPECT_FAILED' }
  $map = @{}
  foreach ($line in ($raw -split "`r?`n")) { $i = $line.IndexOf('='); if ($i -gt 0) { $map[$line.Substring(0, $i)] = $line.Substring($i + 1) } }
  return $map
}
function Get-TestDatabaseUrl {
  $containerEnv = Get-ContainerEnv 'ship11-db-test'
  if ($containerEnv['POSTGRES_USER'] -cne 'ship11_test' -or $containerEnv['POSTGRES_DB'] -cne 'ship11_test') { Fail 'Guard TEST: container ship11-db-test không phải database/user ship11_test.' 'TEST_TARGET_GUARD' }
  $binding = Capture 'docker.exe' @('port','ship11-db-test','5432/tcp')
  if ($binding -ne '127.0.0.1:5433') { Fail 'Guard TEST: ship11-db-test phải lắng nghe đúng 127.0.0.1:5433.' 'TEST_TARGET_GUARD' }
  $password = [string]$containerEnv['POSTGRES_PASSWORD']
  if ([string]::IsNullOrEmpty($password)) { Fail 'Guard TEST: không xác định được mật khẩu của ship11-db-test.' 'TEST_TARGET_GUARD' }
  $url = New-TestDatabaseUrl $password
  $script:ExtraSecrets = @($script:ExtraSecrets + @($password, (ConvertTo-UriComponent $password)))
  return $url
}
function Start-NpmStep([string[]]$NpmArgs,[string]$Stdout,[string]$Stderr) {
  $process = Start-Process -FilePath 'npm.cmd' -ArgumentList $NpmArgs -WorkingDirectory $script:Repo -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr -Wait -PassThru -WindowStyle Hidden
  return $process.ExitCode
}
function Write-RedactedLog([string[]]$Sources,[string]$Destination,[string[]]$Secrets) {
  $lines = @(foreach ($source in $Sources) { if (Test-Path -LiteralPath $source) { Get-Content -LiteralPath $source -Encoding UTF8 } })
  $text = Protect-Text ($lines -join [Environment]::NewLine) $Secrets
  [IO.File]::WriteAllText($Destination, "$text", (New-Object Text.UTF8Encoding($false)))
}
function Invoke-LoggedStep([string[]]$NpmArgs,[string]$Log,[string[]]$Secrets) {
  $rawOut = "$Log.stdout.raw"; $rawErr = "$Log.stderr.raw"
  try { return (Start-NpmStep $NpmArgs $rawOut $rawErr) }
  finally {
    Write-RedactedLog @($rawOut, $rawErr) $Log $Secrets
    Remove-Item -LiteralPath $rawOut,$rawErr -Force -ErrorAction SilentlyContinue
  }
}

function Start-Launcher { Use-LaunchLock 'start' { Start-LauncherLocked } }
function Start-LauncherLocked([scriptblock]$BeforeBackend=$null) {
  Ensure-Dirs; Assert-Tools; $null = Assert-LocalEnv
  Compose @('up','-d','db-dev','db-test')
  Wait-ContainerHealthy 'ship11-db-dev'; Wait-ContainerHealthy 'ship11-db-test'
  if ((Get-DependencyState) -ne 'ok') { Fail 'Dependency thiếu hoặc chưa khớp lockfile đã ghi nhận. Hãy chạy 11Ship-Update trước.' 'DEPENDENCIES_NOT_READY' }
  $target = Get-BackendTarget
  $head = Get-HeadSha
  $null = Get-TargetSituation $target 'khởi động backend'
  $manifest = Build-BackendArtifact $target $head
  Confirm-DevMigrations { $null = Stop-TargetIfOwned $target 'trước khi áp dụng migration DEV' }
  if ($BeforeBackend) { & $BeforeBackend }
  Start-OrReuseBackend $target $manifest $head
}
function Get-UatPin {
  if (!(Test-Path -LiteralPath $script:UatPinFile)) { return $null }
  $sha = ''
  try { $pin = Get-Content -Raw -LiteralPath $script:UatPinFile | ConvertFrom-Json; $sha = "$($pin.sha)".Trim() } catch { }
  if ($sha -notmatch '^[0-9a-fA-F]{40}$') { Fail 'Tệp pin UAT (.11ship-local\uat-pin.json) hỏng hoặc không chứa SHA đầy đủ 40 ký tự. Launcher không tự quay về chế độ main.' 'UAT_PIN_INVALID' }
  return $sha.ToLowerInvariant()
}
function Get-UpdateModeText([string]$Head) {
  try { $pin = Get-UatPin } catch { return 'UAT — tệp pin không hợp lệ (UAT_PIN_INVALID); Update sẽ từ chối' }
  if (!$pin) { return 'main — chỉ fast-forward nhánh main từ origin/main' }
  $short = 'không xác định'
  if ("$Head".Length -ge 7) { $short = "$Head".Substring(0, 7) }
  if ($pin -eq $Head) { return "UAT — pin $($pin.Substring(0, 7)), HEAD khớp; không tự pull" }
  return "UAT — pin $($pin.Substring(0, 7)) nhưng HEAD là $short; Update sẽ từ chối"
}
function Assert-GitSafeState([string]$Pin) {
  $gitDir = Capture 'git.exe' @('rev-parse','--git-dir')
  if ($gitDir -eq $null) { Fail 'Không phải Git repo.' 'NOT_A_GIT_REPO' }
  foreach ($marker in @('MERGE_HEAD','rebase-merge','rebase-apply','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','sequencer')) {
    if (Test-Path -LiteralPath (Join-Path $gitDir $marker)) { Fail "Git operation đang dở: $marker" 'GIT_OPERATION_IN_PROGRESS' }
  }
  if (!$Pin) {
    $branch = Capture 'git.exe' @('symbolic-ref','--short','HEAD')
    if ($branch -eq $null) { Fail 'Đang detached HEAD; hãy chuyển về nhánh main (launcher không tự chuyển nhánh).' 'DETACHED_HEAD' }
    $upstreamName = Capture 'git.exe' @('rev-parse','--abbrev-ref','--symbolic-full-name','@{u}')
    if ($upstreamName -eq $null) { Fail 'Branch chưa có upstream.' 'NO_UPSTREAM' }
    if ($branch -cne 'main') { Fail "Chế độ main chỉ cập nhật nhánh main; đang ở nhánh '$branch'. Launcher không tự chuyển nhánh." 'NOT_MAIN_BRANCH' }
    if ($upstreamName -cne 'origin/main') { Fail "Nhánh main phải theo dõi origin/main; hiện theo dõi '$upstreamName'." 'UPSTREAM_MISMATCH' }
  }
  $status = Capture 'git.exe' @('status','--porcelain','--untracked-files=no')
  if ($null -eq $status) { Fail 'Không đọc được trạng thái Git (git status lỗi); dừng an toàn, chưa cập nhật gì.' 'GIT_STATE_UNREADABLE' }
  if ($status) { Fail 'Có thay đổi tracked chưa commit; launcher không tự stash.' 'DIRTY_TRACKED' }
  $head = Capture 'git.exe' @('rev-parse','HEAD')
  if ("$head" -notmatch '^[0-9a-f]{40}$') { Fail 'Không đọc được commit hiện tại.' 'GIT_STATE_UNREADABLE' }
  return $head
}
function Get-AddedMigrationCount([string]$FromSha,[string]$ToSha) {
  $names = Capture 'git.exe' @('-c','core.quotepath=false','diff','--no-renames','--name-only','--diff-filter=A',$FromSha,$ToSha,'--','database/migrations')
  if ($null -eq $names) { return $null }
  return @("$names" -split "`r?`n" | Where-Object { $_ -match '\.sql$' }).Count
}
function Invoke-GitSourceUpdate {
  $pin = Get-UatPin
  $head = Assert-GitSafeState $pin
  if ($pin) {
    if ($head -ne $pin) { Fail "Chế độ UAT: HEAD $($head.Substring(0, 7)) khác SHA đã pin $($pin.Substring(0, 7)). Launcher không tự pull và không tự checkout; hãy dùng đúng checkout UAT đã pin." 'UAT_SHA_MISMATCH' }
    $script:UpdateResult = [pscustomobject]@{ Mode = 'UAT'; Moved = $false; OldHead = $head; NewHead = $head; OldLauncherHash = '' }
    Write-Ok "Chế độ UAT: HEAD khớp SHA đã pin ($($pin.Substring(0, 7))); không fetch, không cập nhật mã"
    return
  }
  $oldLauncher = File-HashOrEmpty $script:LauncherPath
  & git.exe fetch --prune origin
  if ($LASTEXITCODE -ne 0) { Fail 'git fetch thất bại; không cập nhật và không báo thành công. Kiểm tra mạng rồi chạy lại.' 'GIT_FETCH_FAILED' }
  $upstream = Capture 'git.exe' @('rev-parse','@{u}')
  if ("$upstream" -notmatch '^[0-9a-f]{40}$') { Fail 'Không đọc được commit của origin/main sau khi fetch.' 'GIT_FETCH_FAILED' }
  if ($upstream -eq $head) {
    $script:UpdateResult = [pscustomobject]@{ Mode = 'main'; Moved = $false; OldHead = $head; NewHead = $head; OldLauncherHash = $oldLauncher }
    return
  }
  & git.exe merge-base --is-ancestor $head $upstream
  if ($LASTEXITCODE -eq 1) { Fail 'Không thể fast-forward tới upstream (lịch sử local đã rẽ nhánh hoặc đi trước).' 'NON_FAST_FORWARD' }
  if ($LASTEXITCODE -ne 0) { Fail 'Không kiểm tra được quan hệ lịch sử với upstream (git merge-base lỗi); dừng an toàn, chưa cập nhật gì.' 'GIT_STATE_UNREADABLE' }
  $addedText = Capture 'git.exe' @('-c','core.quotepath=false','diff','--no-renames','--name-only','--diff-filter=A',$head,$upstream)
  if ($null -eq $addedText) { Fail 'Không đọc được danh sách file mà bản cập nhật sẽ thêm (git diff lỗi); dừng trước khi merge để không ghi đè file local (kể cả .env).' 'GIT_DIFF_UNREADABLE' }
  $added = @("$addedText" -split "`r?`n" | Where-Object { $_ })
  foreach ($path in $added) {
    if (Test-Path -LiteralPath (Join-Path $script:Repo $path)) { Fail 'File untracked sẽ bị upstream ghi đè; dừng an toàn, không xóa hay di chuyển file.' 'UNTRACKED_COLLISION' }
  }
  $mergeArguments = @('merge','--ff-only',$upstream)
  & git.exe @mergeArguments
  if ($LASTEXITCODE -ne 0) { Fail 'git merge --ff-only thất bại; mã nguồn giữ nguyên trạng thái trước đó.' 'GIT_UPDATE_FAILED' }
  $newHead = Capture 'git.exe' @('rev-parse','HEAD')
  if ($newHead -ne $upstream) { Fail 'Sau cập nhật HEAD không khớp origin/main.' 'GIT_UPDATE_FAILED' }
  $script:UpdateResult = [pscustomobject]@{ Mode = 'main'; Moved = $true; OldHead = $head; NewHead = $newHead; OldLauncherHash = $oldLauncher }
}
function Confirm-RelaunchedCheckout {
  $pin = Get-UatPin
  $head = Assert-GitSafeState $pin
  if ($head -ne $RelaunchToSha) { Fail "Bản launcher mới thấy HEAD $($head.Substring(0, 7)) khác commit đã cập nhật $($RelaunchToSha.Substring(0, 7)); dừng, không chạy tiếp." 'RELAUNCH_SHA_MISMATCH' }
  if ((File-HashOrEmpty $script:LauncherPath) -ne $RelaunchLauncherHash) { Fail 'Mã launcher trên đĩa khác bản đã cập nhật; dừng, không chạy tiếp.' 'RELAUNCH_LAUNCHER_MISMATCH' }
  $script:UpdateResult = [pscustomobject]@{ Mode = 'relaunch'; Moved = $false; OldHead = $RelaunchFromSha; NewHead = $head; OldLauncherHash = '' }
  Write-Ok "Bản launcher mới đã nhận khóa và xác minh checkout $($head.Substring(0, 7)); tiếp tục các bước còn lại"
}
function Update-Launcher {
  Use-LaunchLock 'update' {
    Ensure-Dirs; Assert-Tools; $null = Assert-LocalEnv
    $script:UpdateResult = $null
    $gitEnvironment = @{ GIT_DIR = $null; GIT_WORK_TREE = $null; GIT_INDEX_FILE = $null }
    Invoke-InRepo {
      Invoke-WithEnv $gitEnvironment {
        if ($script:IsRelaunched) { Confirm-RelaunchedCheckout } else { Invoke-GitSourceUpdate }
      }
    }
    $result = $script:UpdateResult
    if (!$result) { Fail 'Cập nhật không trả kết quả; dừng an toàn.' 'GIT_UPDATE_FAILED' }
    if ($result.Moved) {
      $newLauncher = File-HashOrEmpty $script:LauncherPath
      if ($newLauncher -ne $result.OldLauncherHash) {
        Write-Info 'Bản cập nhật thay đổi chính launcher; chạy lại bước này bằng bản mới (đúng một lần).'
        $code = Invoke-LauncherRelaunch 'Update' $result.OldHead $result.NewHead $newLauncher
        if ($code -ne 0) { Fail "Bản launcher mới kết thúc với lỗi (exit $code); xem thông báo ngay phía trên." 'RELAUNCH_CHILD_FAILED' }
        Write-WarnLine 'Launcher đã được cập nhật và bản mới đã chạy lại bước Update. Tiến trình này dùng mã cũ nên sẽ không chạy thêm lệnh nào; nếu đang ở menu, chọn 0 rồi mở lại launcher.'
        return
      }
    }
    Ensure-Dependencies
    $script:AddedMigrations = 0
    if ($result.OldHead -ne $result.NewHead) { Invoke-InRepo { $script:AddedMigrations = Get-AddedMigrationCount $result.OldHead $result.NewHead } }
    if ($null -eq $script:AddedMigrations) { Write-WarnLine 'MIGRATION_COUNT_UNREADABLE: không đọc được số migration mới của bản cập nhật (git diff lỗi). Không có nghĩa là 0; Start vẫn kiểm tra DB DEV và hỏi trước khi áp dụng.' }
    elseif ($script:AddedMigrations -gt 0) { Write-WarnLine "Bản cập nhật có $($script:AddedMigrations) migration mới. Start sẽ kiểm tra DB DEV và hỏi trước khi áp dụng." }
    $noticeHead = "$($result.NewHead)"
    if ($noticeHead -cmatch '^[0-9a-f]{40}$') { $null = Write-BackendUpdateNotice $noticeHead }
    if ($result.Mode -eq 'UAT') { Write-Ok 'Kiểm tra checkout UAT hoàn tất (chỉ mã nguồn; chưa build hay chạy lại backend)' }
    elseif ($result.Moved -or $result.Mode -eq 'relaunch') { Write-Ok 'Cập nhật MÃ NGUỒN và dependency hoàn tất (fast-forward). Update không build lại hay chạy lại backend: dùng Start để có artifact và process mới.' }
    else { Write-Ok 'Cập nhật mã nguồn hoàn tất: đã ở commit mới nhất của origin/main (chưa build hay chạy lại backend)' }
  }
}
function Test-Launcher { Use-LaunchLock 'test' { Test-LauncherLocked } }
function Test-LauncherLocked {
  Ensure-Dirs; Assert-Tools; $null = Assert-LocalEnv
  Compose @('up','-d','db-test'); Wait-ContainerHealthy 'ship11-db-test'
  $ciOnly = @{ TEST_WRONG_USER_DATABASE_URL=$null; TEST_REMOTE_PATH_DATABASE_URL=$null; TEST_REMOTE_PATH_RUNTIME_URL=$null; PGPASSWORD=$null }
  Invoke-WithEnv $ciOnly { Ensure-Dependencies }
  $testUrl = Get-TestDatabaseUrl
  $secrets = Get-KnownSecrets
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; $sha = Capture 'git.exe' @('-C',$script:Repo,'rev-parse','HEAD')
  $summary = New-Object 'Collections.Generic.List[object]'
  Write-Info 'Đích test: ship11_test@127.0.0.1:5433/ship11_test (mật khẩu được ẩn). DB DEV không bị đụng tới.'
  Invoke-WithEnv (@{ APP_ENV='test'; NODE_ENV='test'; DATABASE_URL=$testUrl } + $ciOnly) {
    foreach ($name in @($ciOnly.Keys)) { if ([Environment]::GetEnvironmentVariable($name, 'Process')) { Fail "Guard TEST: biến $name vẫn còn trong môi trường test." 'TEST_ENV_GUARD' } }
    if ($env:APP_ENV -cne 'test' -or $env:DATABASE_URL -cne $testUrl -or $env:DATABASE_URL -notmatch '^postgres://ship11_test:[A-Za-z0-9\-._~%]*@127\.0\.0\.1:5433/ship11_test$') {
      Fail 'Guard TEST từ chối môi trường test trước khi chạy suite.' 'TEST_TARGET_GUARD'
    }
    foreach ($step in @(
      @('lint','run','lint'), @('typecheck','run','typecheck'), @('build','run','build'), @('launcher-contract','run','launcher:test'), @('deploy','run','deploy:test'),
      @('unit','run','test:unit'), @('migrate-test','run','db:migrate'), @('integration-local','run','test:integration'), @('progress-test','run','progress:test'), @('progress-check','run','progress:check')
    )) {
      $name = $step[0]; $log = Join-Path $script:Logs "$stamp-$name.log"; Write-Info "Test: $name"
      if ($name -eq 'progress-check' -and !$env:GITHUB_TOKEN -and !$env:GH_TOKEN) {
        $summary.Add([pscustomobject]@{step=$name;result='SKIP';exitCode=0;log='Cần GITHUB_TOKEN hoặc GH_TOKEN; CI vẫn chạy check tương ứng.'})
        Write-WarnLine 'Bỏ qua progress-check vì máy Owner không có GitHub token.'
        continue
      }
      $code = Invoke-LoggedStep @($step[1..($step.Count-1)]) $log $secrets
      $summary.Add([pscustomobject]@{step=$name;result=if($code -eq 0){'PASS'}else{'FAIL'};exitCode=$code;log=$log})
      if ($code -ne 0) { break }
    }
  }
  $result = if (@($summary | Where-Object result -eq 'FAIL').Count) {'FAIL'} else {'PASS'}
  @{timestamp=(Get-Date).ToUniversalTime().ToString('o');commit=$sha;result=$result;steps=$summary.ToArray()} | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 -LiteralPath $script:LastTest
  Write-Host (($summary | Format-Table -AutoSize | Out-String).TrimEnd())
  if ($result -ne 'PASS') { Fail "Test FAIL; xem log trong $script:Logs." 'TEST_FAILED' }
  Write-Ok "Toàn bộ local test PASS cho commit $sha"
}
function Stop-Launcher { Use-LaunchLock 'stop' { Stop-LauncherLocked } }
function Stop-LauncherLocked {
  Ensure-Dirs
  foreach ($appId in @('Admin', 'Food', 'Ship')) { Stop-AppTarget $appId }
  $target = Get-BackendTarget
  $ownership = Get-TargetOwnership $target
  if ($ownership.Status -eq 'UNVERIFIED') { Fail (Get-UnverifiedText $target $ownership 'dừng backend') 'PROCESS_IDENTITY_UNVERIFIED' }
  if ($ownership.Status -eq 'OWNED') { Stop-TargetProcess $target $ownership; Write-Ok 'Đã dừng đúng backend do launcher quản lý (đã xác minh PID, giờ khởi động, node và script build)' }
  elseif ($ownership.Status -eq 'STALE') { Write-WarnLine "Bản ghi backend cũ ($($ownership.Text)); không dừng process nào, chỉ dọn bản ghi."; Remove-TargetRegistry $target }
  else { Write-Info 'Không có backend nào do launcher quản lý đang chạy.' }
  if (!$KeepDatabases) { $null = Assert-LocalEnv; Assert-Docker; Compose @('stop','db-dev','db-test'); Write-Ok 'Đã dừng DB; volume DEV được giữ nguyên' }
}
function Get-LastTestStatus([string]$SummaryPath,[string]$Head) {
  if (!(Test-Path -LiteralPath $SummaryPath)) { return [pscustomobject]@{ Label='CHƯA TEST'; Text='CHƯA TEST — chưa có summary hợp lệ. Hãy chạy 11Ship-Test.' } }
  $s = $null
  try { $s = Get-Content -Raw -LiteralPath $SummaryPath | ConvertFrom-Json } catch { }
  if (!$s -or "$($s.commit)" -notmatch '^[0-9a-f]{40}$' -or "$($s.result)" -notin @('PASS','FAIL')) {
    return [pscustomobject]@{ Label='KHÔNG HỢP LỆ'; Text='KHÔNG HỢP LỆ — summary test hỏng hoặc thiếu commit SHA. Hãy chạy lại 11Ship-Test.' }
  }
  $old = "$($s.commit)".Substring(0, 7)
  if ("$Head" -notmatch '^[0-9a-f]{40}$' -or $s.commit -ne $Head) {
    $now = if ("$Head".Length -ge 7) { "$Head".Substring(0, 7) } else { 'không xác định' }
    return [pscustomobject]@{ Label='STALE'; Text="STALE — commit hiện tại $now CHƯA được test. Kết quả cũ ($($s.result)) thuộc commit $old. Hãy chạy 11Ship-Test." }
  }
  return [pscustomobject]@{ Label="$($s.result)"; Text="$($s.result) — commit $old, lúc $($s.timestamp)" }
}
function Status-Launcher {
  Ensure-Dirs
  Write-Info "Repo: $script:Repo"
  $branch = Capture 'git.exe' @('-C',$script:Repo,'branch','--show-current'); $up = Capture 'git.exe' @('-C',$script:Repo,'rev-parse','--abbrev-ref','@{u}')
  $head = Capture 'git.exe' @('-C',$script:Repo,'rev-parse','HEAD')
  $dirty = [bool](Capture 'git.exe' @('-C',$script:Repo,'status','--porcelain'))
  $aheadBehind = if ($up) { "$(Capture 'git.exe' @('-C',$script:Repo,'rev-list','--left-right','--count','HEAD...@{u}'))" -replace '\s+','/' } else { 'N/A' }
  Write-Host "Git: branch=$branch upstream=$up ahead/behind=$aheadBehind commit=$head dirty=$dirty"
  Write-Host "Chế độ cập nhật: $(Get-UpdateModeText $head)"
  foreach ($pair in @(@('Node','node.exe','--version'),@('npm','npm.cmd','--version'),@('Docker','docker.exe','--version'))) { if (Command-Exists $pair[1]) { Write-Host "$($pair[0]): $(Capture $pair[1] @($pair[2]))" } else { Write-Host "$($pair[0]): không có" } }
  $ps = if (Command-Exists 'docker.exe') { Capture 'docker.exe' @('compose','--env-file',$script:EnvFile,'-f',$script:Compose,'ps') } else { $null }
  if ($ps -eq $null) { Write-Host 'Database: không đọc được — Docker chưa chạy hoặc thiếu .env' } else { Write-Host $ps }
  foreach ($line in @(Get-BackendIdentityLines $head)) { Write-Host $line }
  Write-Host "Health (chỉ để tham khảo, không chứng minh quyền sở hữu) live=$(Http-Status (Get-BackendUrl 'live')) ready=$(Http-Status (Get-BackendUrl 'ready'))"
  foreach ($line in @(Get-AppStatusLines $head)) { Write-Host $line }
  Write-Host "Test gần nhất: $((Get-LastTestStatus $script:LastTest $head).Text)"
}
function Get-DesktopFolder { return [Environment]::GetFolderPath('Desktop') }
function Save-DesktopShortcut([string]$Link,[string]$Target,[string]$WorkingDirectory) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($Link); $shortcut.TargetPath = $Target; $shortcut.WorkingDirectory = $WorkingDirectory; $shortcut.Save()
}
function Get-ShortcutPlan {
  $local = Join-Path (Join-Path $script:Repo 'tools') 'local'
  return @(
    [pscustomobject]@{ Name = '11Ship Test.lnk';  Target = (Join-Path $local '11Ship.cmd') },
    [pscustomobject]@{ Name = '11Ship Admin.lnk'; Target = (Join-Path $local '11Ship-Admin.cmd') },
    [pscustomobject]@{ Name = '11Ship Food.lnk';  Target = (Join-Path $local '11Ship-Food.cmd') },
    [pscustomobject]@{ Name = '11Ship Ship.lnk';  Target = (Join-Path $local '11Ship-Ship.cmd') }
  )
}
function Install-Shortcut {
  $plan = @(Get-ShortcutPlan)
  foreach ($item in $plan) { if (!(Test-Path -LiteralPath $item.Target -PathType Leaf)) { Fail "Thiếu $($item.Target); không tạo shortcut." 'SHORTCUT_TARGET_MISSING' } }
  $desktop = Get-DesktopFolder
  if (!$desktop -or !(Test-Path -LiteralPath $desktop -PathType Container)) { Fail 'Không tìm thấy thư mục Desktop; không tạo shortcut.' 'SHORTCUT_DESKTOP_MISSING' }
  foreach ($item in $plan) {
    $link = Join-Path $desktop $item.Name
    Save-DesktopShortcut $link $item.Target $script:Repo
    Write-Ok "Đã tạo shortcut: $link -> $($item.Target)"
  }
}

$script:AppCatalog = [ordered]@{
  Admin = [pscustomobject]@{ Name = 'Web Admin';             Url = 'https://localhost:8443'; Runtime = 'scripts/admin-web-dev.mjs'; Package = 'M00.05/M00.08'; Launch = 'client'; Key = 'admin-web'; Short = 'Web Admin'; BuildScript = 'build:admin-web'; Pending = '' }
  Food  = [pscustomobject]@{ Name = '11Food (khách + quán)'; Url = 'https://localhost:8444'; Runtime = 'scripts/food-web-dev.mjs';  Package = 'M00.05/M00.06'; Launch = 'client'; Key = 'food-web'; Short = '11Food';    BuildScript = 'build:food-web'; Pending = '' }
  Ship  = [pscustomobject]@{ Name = '11Ship (shipper)';           Url = 'https://localhost:8445'; Runtime = 'scripts/ship-web-dev.mjs';  Package = 'M00.05/M00.07'; Launch = 'client'; Key = 'ship-web'; Short = '11Ship';    BuildScript = 'build:ship-web'; Pending = '' }
}
$script:OrchestratorCapabilities = [ordered]@{
  ExclusiveLock    = [pscustomobject]@{ Ready = $true;  Code = 'LAUNCH_LOCK_MISSING';       Package = 'M00.02'; Text = 'chưa có khóa độc quyền dùng chung cho update/build/migration/process' }
  ArtifactIdentity = [pscustomobject]@{ Ready = $true;  Code = 'ARTIFACT_IDENTITY_MISSING'; Package = 'M00.03'; Text = 'chưa có định danh artifact/process để xác minh đúng bản đang chạy' }
  AppLaunchSequence = [pscustomobject]@{ Ready = $true;  Code = 'APP_LAUNCH_SEQUENCE_MISSING'; Package = 'M00.05'; Text = 'chưa có trình tự mở ứng dụng (HTTPS local, máy chủ riêng của bề mặt, trình duyệt)' }
}
function Get-AppLaunchBlockers([string]$AppId) {
  $entry = $script:AppCatalog[$AppId]
  if (!$entry) { Fail "Ứng dụng không hợp lệ: $AppId. Chỉ có Admin, Food, Ship." 'APP_UNKNOWN' }
  $blockers = New-Object 'Collections.Generic.List[object]'
  $runtimeMissing = (!$entry.Runtime -or !(Test-Path -LiteralPath (Join-Path $script:Repo $entry.Runtime) -PathType Leaf))
  if (!$runtimeMissing -and $entry.Launch -eq 'client') {
    $helpers = @('scripts/client-web-check.mjs', 'scripts/client-web-build.mjs')
    if ($AppId -eq 'Admin') { $helpers = @('scripts/client-web-check.mjs', 'scripts/admin-web-build.mjs', 'scripts/admin-auth-init-limit-config.js', 'scripts/admin-auth-bootstrap-system.js') }
    foreach ($helper in $helpers) { if (!(Test-Path -LiteralPath (Join-Path $script:Repo $helper) -PathType Leaf)) { $runtimeMissing = $true } }
  }
  if ($runtimeMissing) {
    $blockers.Add([pscustomobject]@{ Code = 'APP_RUNTIME_MISSING'; Package = $entry.Package; Text = "chưa có máy chủ chạy thật cho $($entry.Name) (không dùng bản xem thử thay thế)" })
  }
  if ($entry.Launch -ne 'client') {
    $blockers.Add([pscustomobject]@{ Code = 'APP_LAUNCH_PACKAGE_MISSING'; Package = 'M00.08'; Text = "launcher chưa mở được $($entry.Name): $($entry.Pending)" })
  }
  foreach ($capability in @($script:OrchestratorCapabilities.Values)) {
    if (!$capability.Ready) { $blockers.Add([pscustomobject]@{ Code = $capability.Code; Package = $capability.Package; Text = $capability.Text }) }
  }
  return @($blockers.ToArray())
}
function Open-AppLauncher([string]$AppId) {
  if (!$AppId) { Fail 'Thiếu tên ứng dụng. Hãy mở 11Ship-Admin.cmd, 11Ship-Food.cmd hoặc 11Ship-Ship.cmd.' 'APP_NOT_SPECIFIED' }
  $entry = $script:AppCatalog[$AppId]
  if (!$entry) { Fail "Ứng dụng không hợp lệ: $AppId. Chỉ có Admin, Food, Ship." 'APP_UNKNOWN' }
  $blockers = @(Get-AppLaunchBlockers $AppId)
  if ($blockers.Count) {
    $lines = @($blockers | ForEach-Object { "  - $($_.Code): $($_.Text) (gói $($_.Package))" }) -join [Environment]::NewLine
    $nl = [Environment]::NewLine
    Fail ("$($entry.Name) chưa sẵn sàng để mở ($($entry.Url)). Còn thiếu:$nl$lines${nl}Chưa làm gì: không cập nhật mã, không bật database hoặc backend, không mở trình duyệt.") 'APP_NOT_READY'
  }
  if ($entry.Launch -eq 'client') { Open-ClientApp $AppId; return }
  Fail "$($entry.Name): các điều kiện đã khai báo sẵn sàng nhưng trình tự mở ứng dụng chưa được triển khai." 'APP_LAUNCH_NOT_IMPLEMENTED'
}
function Invoke-LauncherCommand([string]$Name) {
  if ($script:LauncherStale) { Fail $script:StaleMessage 'LAUNCHER_RELOAD_REQUIRED' }
  switch ($Name) { 'Start' { Start-Launcher } 'Update' { Update-Launcher } 'Test' { Test-Launcher } 'Stop' { Stop-Launcher } 'Status' { Status-Launcher } 'InstallShortcut' { Install-Shortcut } 'App' { Open-AppLauncher $App } 'Versions' { Run (Join-Path $script:Repo 'tools\local\11Ship-Versions.cmd') @() } default { Menu } }
}
function Write-Failure($ErrorRecord) { Write-Host (Protect-Text "$($ErrorRecord.Exception.Message)" (Get-KnownSecrets)) -ForegroundColor Red }
function Menu {
  $names = @{ '1'='Start'; '2'='Update'; '3'='Test'; '4'='Stop'; '5'='Status'; '6'='InstallShortcut'; '7'='Versions' }
  while ($true) {
    Write-Host ''
    Write-Host '=============== 11Ship — Công cụ test local ===============' -ForegroundColor Yellow
    Write-Host '  1. Start   — Bật database và backend'
    Write-Host '  2. Update  — Lấy mã mới nhất (chỉ fast-forward)'
    Write-Host '  3. Test    — Chạy toàn bộ kiểm tra kỹ thuật trên DB TEST'
    Write-Host '  4. Stop    — Dừng backend và database (giữ dữ liệu DEV)'
    Write-Host '  5. Status  — Xem trạng thái hiện tại'
    Write-Host '  6. Tạo shortcut trên Desktop'
    Write-Host '  7. Quản lý phiên bản'
    Write-Host '  0. Thoát'
    $choice = Read-Host 'Nhập số rồi nhấn Enter'
    if ($choice -eq $null) { return }
    $choice = "$choice".Trim()
    if ($choice -eq '0') { return }
    if (!$names.ContainsKey($choice)) {
      if (Test-InputRedirected) { return }
      Write-WarnLine 'Lựa chọn không hợp lệ. Hãy nhập một số từ 0 đến 7.'
      continue
    }
    $name = $names[$choice]
    try { Invoke-LauncherCommand $name; Write-Host "Kết quả ${name}: THÀNH CÔNG" -ForegroundColor Green }
    catch { Write-Failure $_; Write-Host "Kết quả ${name}: THẤT BẠI" -ForegroundColor Red }
  }
}

function Get-PauseDecision([bool]$NoPauseRequested,[bool]$InputRedirected,[bool]$OutputRedirected,[int]$ConsoleProcessCount,[string]$ParentName,[string]$ParentCommandLine) {
  if ($NoPauseRequested -or $InputRedirected -or $OutputRedirected) { return $false }
  if ($ConsoleProcessCount -lt 1 -or $ConsoleProcessCount -gt 2) { return $false }
  if ("$ParentName" -notmatch '^(?i)cmd(\.exe)?$') { return $false }
  return [bool]("$ParentCommandLine" -match '(?i)(^|\s)/c(\s|"|$)')
}
function Get-ConsoleProcessCount {
  try {
    if (-not ('Ship11.ConsoleNative' -as [type])) {
      Add-Type -Namespace Ship11 -Name ConsoleNative -MemberDefinition '[DllImport("kernel32.dll", SetLastError = true)] public static extern uint GetConsoleProcessList(uint[] processList, uint processCount);'
    }
    $buffer = New-Object 'uint32[]' 16
    return [int][Ship11.ConsoleNative]::GetConsoleProcessList($buffer, 16)
  } catch { return 0 }
}
function Get-ParentProcessInfo {
  try {
    $me = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($me.ParentProcessId)"
    return [pscustomobject]@{ Name="$($parent.Name)"; CommandLine="$($parent.CommandLine)" }
  } catch { return [pscustomobject]@{ Name=''; CommandLine='' } }
}
function Get-PauseState {
  $state = [pscustomobject]@{ Wait=$false; ConsoleProcesses=0; Parent='' }
  if ($NoPause -or $env:SHIP11_NO_PAUSE -eq '1') { return $state }
  if ((Test-InputRedirected) -or (Test-OutputRedirected)) { return $state }
  $parent = Get-ParentProcessInfo
  $state.Parent = $parent.Name
  $state.ConsoleProcesses = Get-ConsoleProcessCount
  $state.Wait = Get-PauseDecision $false $false $false $state.ConsoleProcesses $parent.Name $parent.CommandLine
  return $state
}
function Write-RunRecord([string]$Name,[int]$ExitCode,$PauseState) {
  try {
    Ensure-Dirs
    @{ command=$Name; exitCode=$ExitCode; finishedUtc=[DateTime]::UtcNow.ToString('o'); waitedForOwner=[bool]$PauseState.Wait; consoleProcesses=$PauseState.ConsoleProcesses; parent=$PauseState.Parent } | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath $script:LastRun
  } catch { }
}

function Invoke-LauncherMain {
  $script:IsRelaunched = [bool]$RelaunchToken
  $script:TakeoverPending = $script:IsRelaunched
  $exitCode = 0
  try {
    if ($script:IsRelaunched) { Assert-RelaunchParameters }
    Invoke-LauncherCommand $Command
  } catch { Write-Failure $_; $exitCode = 1 }
  if ($exitCode -ne 0 -and $script:RelaunchExitCode -ne 0) { $exitCode = $script:RelaunchExitCode }
  if ($Command -ne 'Menu') {
    if ($script:IsRelaunched) { exit $exitCode }
    $label = if ($Command -eq 'App') { "App $App".Trim() } else { $Command }
    if ($exitCode -eq 0) { Write-Host "Kết quả ${label}: THÀNH CÔNG (exit 0)" -ForegroundColor Green }
    else { Write-Host "Kết quả ${label}: THẤT BẠI (exit $exitCode)" -ForegroundColor Red }
    $pauseState = Get-PauseState
    Write-RunRecord $label $exitCode $pauseState
    if ($pauseState.Wait) { Write-Host ''; [void](Read-Host 'Nhấn Enter để đóng cửa sổ') }
  }
  exit $exitCode
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-LauncherMain }
