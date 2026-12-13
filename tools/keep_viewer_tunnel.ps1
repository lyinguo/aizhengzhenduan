# Keep a loopback-only viewer tunnel alive in the current Windows login session.
# Example: .\tools\keep_viewer_tunnel.ps1 -Destination user@host -Port 22 -IdentityFile C:\keys\viewer
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$')]
    [string]$Destination,
    [Parameter(Mandatory)][string]$IdentityFile,
    [ValidateRange(1,65535)][int]$Port = 22,
    [ValidateRange(1,65535)][int]$LocalPort = 18080,
    [ValidateRange(1,65535)][int]$RemotePort = 8080,
    [switch]$Once
)
$ErrorActionPreference = 'Stop'
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
$key = Get-Item -LiteralPath $IdentityFile -ErrorAction Stop
if ($key.PSIsContainer -or !(Test-Path -LiteralPath $ssh)) { throw 'Check the key file and Windows OpenSSH client.' }
$forward = "127.0.0.1:$LocalPort" + ":127.0.0.1:$RemotePort"
$sshArgs = @('-N','-T','-F','NUL','-o','BatchMode=yes','-o','IdentitiesOnly=yes',
    '-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes',
    '-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',
    '-i',$key.FullName,'-L',$forward,'-p',"$Port",$Destination)
$guard = [Threading.Mutex]::new($false, "Local\ViewerTunnel-$LocalPort")
$held = $false
try {
    try { $held = $guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { Write-Output "Already managed on $LocalPort"; exit 0 }
    $delay = 5
    while ($true) {
        $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        if ($listeners | Where-Object { $_.Port -eq $LocalPort -and $_.Address.ToString() -in @('127.0.0.1','0.0.0.0','::') }) {
            Write-Output "Port $LocalPort is already occupied. No changes made."
            exit 2
        }
        $started = [DateTime]::UtcNow
        Write-Output "$(Get-Date -Format s) Connecting local port $LocalPort"
        # Keep only the latest connection errors, even if a forwarding target stays offline.
        $ErrorActionPreference = 'Continue'
        $messages = & $ssh @sshArgs 2>&1 | Select-Object -Last 6
        $status = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        $reason = $messages -join ' '
        Write-Output "$(Get-Date -Format s) Tunnel stopped ($status) $reason"
        if ($Once) { exit $status }
        if ($reason -match 'Permission denied|Host key verification failed|IDENTIFICATION HAS CHANGED|Load key|bad permissions|Address already in use') {
            exit 3
        }
        if (([DateTime]::UtcNow - $started).TotalSeconds -ge 60) { $delay = 5 }
        Start-Sleep -Seconds $delay
        $delay = [Math]::Min(60, $delay * 2)
    }
} finally {
    if ($held) { $guard.ReleaseMutex() }
    $guard.Dispose()
}
