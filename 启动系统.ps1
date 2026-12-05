param([switch]$Restart, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$workspacePath = $PSScriptRoot
$runtimePath = Join-Path $workspacePath 'runtime\node.exe'
$baseUrl = 'http://127.0.0.1:18732'
$applicationName = 'project-materials-trial'

if (-not (Test-Path -LiteralPath $runtimePath -PathType Leaf)) {
    throw '缺少随程序提供的运行环境 runtime\node.exe，请恢复完整程序目录。'
}

$appFolder = Join-Path $workspacePath 'app'
[string[]]$moduleNames = Get-ChildItem -LiteralPath $appFolder -Filter '*.mjs' -File | ForEach-Object Name
[Array]::Sort($moduleNames, [StringComparer]::Ordinal)
$expectedBuild = ($moduleNames | ForEach-Object {
    (Get-FileHash -LiteralPath (Join-Path $appFolder $_) -Algorithm SHA256).Hash.ToLowerInvariant()
}) -join ''

function Get-InventoryHealth {
    try { Invoke-RestMethod -Uri "$baseUrl/api/health" -TimeoutSec 2 }
    catch { $null }
}

$health = Get-InventoryHealth
if ($health.application -eq $applicationName -and ($Restart -or $health.build -ne $expectedBuild)) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 18732 -State Listen)
    if ($listeners.Count -ne 1) { throw '无法确认当前进销存服务，请检查 18732 端口。' }
    $process = Get-Process -Id $listeners[0].OwningProcess
    if ($process.Path -ne $runtimePath) { throw '18732 端口由其他程序占用，未自动关闭。' }
    Stop-Process -Id $process.Id
    if (-not $process.WaitForExit(5000)) { throw '旧版进销存服务未退出，请稍后重试。' }
    $health = $null
}

if ($health.application -ne $applicationName) {
    $logDirectory = Join-Path $workspacePath 'logs'
    New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
    $service = Start-Process -FilePath $runtimePath -ArgumentList @('app/server.mjs') -WorkingDirectory $workspacePath -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory '运行日志.txt') -RedirectStandardError (Join-Path $logDirectory '错误日志.txt')
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 300
        $health = Get-InventoryHealth
        if ($health.application -eq $applicationName -and $health.build -eq $expectedBuild) { break }
        if ($service.HasExited) { break }
    }
}
if ($health.application -ne $applicationName -or $health.build -ne $expectedBuild) {
    throw '新版服务未启动，请检查 logs 中的错误日志，或确认 18732 端口是否被占用。'
}
if (-not $NoBrowser) { Start-Process $baseUrl }
