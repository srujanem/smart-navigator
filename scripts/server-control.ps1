param(
    [ValidateSet("gui", "on", "off", "restart", "status")]
    [string]$Action = "gui"
)

$ErrorActionPreference = "SilentlyContinue"

$RootDir     = "C:\campusnavigator"
$BackendDir  = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"
$LogsDir     = Join-Path $RootDir "logs"
$PythonExe   = Join-Path $BackendDir ".venv\Scripts\python.exe"
$ViteBin     = Join-Path $FrontendDir "node_modules\vite\bin\vite.js"

# Locate node.exe reliably even when launched from Explorer / Desktop shortcut
$NodeExe = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $NodeExe)) {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    $cmdNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmdNode) { $NodeExe = $cmdNode.Source }
}

$BackendPort  = 8000
$FrontendPort = 5173
$AppUrl       = "http://localhost:$FrontendPort/"

if (-not (Test-Path $LogsDir)) {
    New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
}

function Get-ListeningPids {
    param([int]$Port)
    $pids = @()
    try {
        $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if ($conns) {
            $pids = @($conns | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 })
        }
    } catch {}
    if ($pids.Count -eq 0) {
        $lines = netstat -ano 2>$null | Select-String -Pattern ":$Port\s+.*LISTENING\s+(\d+)\s*$"
        foreach ($m in $lines) {
            $pidVal = [int]$m.Matches[0].Groups[1].Value
            if ($pidVal -gt 0 -and ($pids -notcontains $pidVal)) {
                $pids += $pidVal
            }
        }
    }
    return $pids
}

function Test-PortOnline {
    param([int]$Port)
    return ((Get-ListeningPids -Port $Port).Count -gt 0)
}

function Start-AppServers {
    $errors = @()

    if (-not (Test-PortOnline -Port $BackendPort)) {
        if (-not (Test-Path $PythonExe)) {
            $errors += "Python venv not found at $PythonExe"
        } else {
            $bOut = Join-Path $LogsDir "backend.out.log"
            $bErr = Join-Path $LogsDir "backend.err.log"
            Start-Process -FilePath $PythonExe `
                -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "$BackendPort" `
                -WorkingDirectory $BackendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput $bOut `
                -RedirectStandardError $bErr | Out-Null
        }
    }

    if (-not (Test-PortOnline -Port $FrontendPort)) {
        if (-not (Test-Path $NodeExe)) {
            $errors += "Node.js not found at $NodeExe"
        } elseif (-not (Test-Path $ViteBin)) {
            $errors += "Vite not found at $ViteBin (run npm install in frontend)"
        } else {
            $fOut = Join-Path $LogsDir "frontend.out.log"
            $fErr = Join-Path $LogsDir "frontend.err.log"
            Start-Process -FilePath $NodeExe `
                -ArgumentList "`"$ViteBin`"", "--port", "$FrontendPort", "--strictPort" `
                -WorkingDirectory $FrontendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput $fOut `
                -RedirectStandardError $fErr | Out-Null
        }
    }

    return $errors
}

function Stop-AppServers {
    $targetPids = New-Object System.Collections.Generic.HashSet[int]

    foreach ($p in (Get-ListeningPids -Port $BackendPort))  { [void]$targetPids.Add([int]$p) }
    foreach ($p in (Get-ListeningPids -Port $FrontendPort)) { [void]$targetPids.Add([int]$p) }

    # Also catch any still-starting Smart Navigator uvicorn or vite processes
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
        foreach ($pr in $procs) {
            $cl = [string]$pr.CommandLine
            if (-not $cl) { continue }
            if (($cl -like "*campusnavigator*" -and $cl -like "*uvicorn*app.main:app*") -or
                ($cl -like "*campusnavigator*" -and $cl -like "*vite*")) {
                if ($pr.ProcessId -gt 0 -and $pr.ProcessId -ne $PID) {
                    [void]$targetPids.Add([int]$pr.ProcessId)
                }
            }
        }
    } catch {}

    foreach ($pidToKill in $targetPids) {
        Start-Process -FilePath "taskkill.exe" -ArgumentList "/PID", "$pidToKill", "/T", "/F" -WindowStyle Hidden -Wait | Out-Null
    }
}

# Handle headless CLI commands
if ($Action -ne "gui") {
    if ($Action -eq "on") {
        $errs = Start-AppServers
        if ($errs.Count -gt 0) {
            Write-Output ("ERROR: " + ($errs -join "; "))
            exit 1
        }
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            if ((Test-PortOnline -Port $BackendPort) -and (Test-PortOnline -Port $FrontendPort)) { break }
            Start-Sleep -Milliseconds 300
        }
    } elseif ($Action -eq "off") {
        Stop-AppServers
        Start-Sleep -Milliseconds 500
    } elseif ($Action -eq "restart") {
        Stop-AppServers
        Start-Sleep -Milliseconds 600
        $errs = Start-AppServers
        if ($errs.Count -gt 0) {
            Write-Output ("ERROR: " + ($errs -join "; "))
            exit 1
        }
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            if ((Test-PortOnline -Port $BackendPort) -and (Test-PortOnline -Port $FrontendPort)) { break }
            Start-Sleep -Milliseconds 300
        }
    }

    $bUp = Test-PortOnline -Port $BackendPort
    $fUp = Test-PortOnline -Port $FrontendPort
    Write-Output ("Frontend (5173): " + ($(if ($fUp) { "ONLINE" } else { "OFFLINE" })))
    Write-Output ("Backend  (8000): " + ($(if ($bUp) { "ONLINE" } else { "OFFLINE" })))
    exit 0
}

# ============================================================================
# NATIVE WINDOWS GUI CONTROL PANEL (System.Windows.Forms)
# ============================================================================

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Prevent multiple duplicate control panel windows; focus existing window if already open
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SmartNavigatorServerControlPanel", [ref]$createdNew)
if (-not $createdNew) {
    Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
    [DllImport("user32.dll")] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
    $hwnd = [WinFocus]::FindWindow($null, "Smart Navigator - Server Control")
    if ($hwnd -ne [IntPtr]::Zero) {
        [WinFocus]::ShowWindow($hwnd, 9) | Out-Null
        [WinFocus]::SetForegroundWindow($hwnd) | Out-Null
    }
    exit 0
}

[System.Windows.Forms.Application]::EnableVisualStyles()

# Palette (modern slate dark theme)
$BgMain      = [System.Drawing.Color]::FromArgb(15, 23, 42)    # #0F172A
$BgCard      = [System.Drawing.Color]::FromArgb(30, 41, 59)    # #1E293B
$TextPrimary = [System.Drawing.Color]::FromArgb(248, 250, 252) # #F8FAFC
$TextMuted   = [System.Drawing.Color]::FromArgb(148, 163, 184) # #94A3B8
$GreenBtn    = [System.Drawing.Color]::FromArgb(16, 185, 129)  # #10B981
$RedBtn      = [System.Drawing.Color]::FromArgb(225, 29, 72)   # #E11D48
$BlueBtn     = [System.Drawing.Color]::FromArgb(14, 165, 233)  # #0EA5E9
$SlateBtn    = [System.Drawing.Color]::FromArgb(51, 65, 85)    # #334155
$GreenText   = [System.Drawing.Color]::FromArgb(52, 211, 153)  # #34D399
$RedText     = [System.Drawing.Color]::FromArgb(251, 113, 133) # #FB7185
$AmberText   = [System.Drawing.Color]::FromArgb(251, 191, 36)  # #FBBF24

$DotChar     = [char]0x25CF

$form = New-Object System.Windows.Forms.Form
$form.Text = "Smart Navigator - Server Control"
$form.Size = New-Object System.Drawing.Size(440, 355)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.BackColor = $BgMain
$form.ForeColor = $TextPrimary
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)

# Header
$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = "Smart Navigator Server"
$lblTitle.Font = New-Object System.Drawing.Font("Segoe UI", 14, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = $TextPrimary
$lblTitle.Location = New-Object System.Drawing.Point(20, 16)
$lblTitle.AutoSize = $true
$form.Controls.Add($lblTitle)

$lblSub = New-Object System.Windows.Forms.Label
$lblSub.Text = "Local Workspace: C:\campusnavigator"
$lblSub.Font = New-Object System.Drawing.Font("Segoe UI", 8.5)
$lblSub.ForeColor = $TextMuted
$lblSub.Location = New-Object System.Drawing.Point(22, 44)
$lblSub.AutoSize = $true
$form.Controls.Add($lblSub)

# Status Card Panel
$panelStatus = New-Object System.Windows.Forms.Panel
$panelStatus.BackColor = $BgCard
$panelStatus.Location = New-Object System.Drawing.Point(20, 72)
$panelStatus.Size = New-Object System.Drawing.Size(384, 88)
$form.Controls.Add($panelStatus)

$lblFeName = New-Object System.Windows.Forms.Label
$lblFeName.Text = "Frontend Web App (Vite  :5173)"
$lblFeName.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$lblFeName.ForeColor = $TextPrimary
$lblFeName.Location = New-Object System.Drawing.Point(14, 15)
$lblFeName.AutoSize = $true
$panelStatus.Controls.Add($lblFeName)

$lblFeState = New-Object System.Windows.Forms.Label
$lblFeState.Text = "Checking..."
$lblFeState.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$lblFeState.ForeColor = $AmberText
$lblFeState.Location = New-Object System.Drawing.Point(272, 15)
$lblFeState.Size = New-Object System.Drawing.Size(100, 22)
$lblFeState.TextAlign = "MiddleRight"
$panelStatus.Controls.Add($lblFeState)

$lblBeName = New-Object System.Windows.Forms.Label
$lblBeName.Text = "Backend API (FastAPI  :8000)"
$lblBeName.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$lblBeName.ForeColor = $TextPrimary
$lblBeName.Location = New-Object System.Drawing.Point(14, 50)
$lblBeName.AutoSize = $true
$panelStatus.Controls.Add($lblBeName)

$lblBeState = New-Object System.Windows.Forms.Label
$lblBeState.Text = "Checking..."
$lblBeState.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$lblBeState.ForeColor = $AmberText
$lblBeState.Location = New-Object System.Drawing.Point(272, 50)
$lblBeState.Size = New-Object System.Drawing.Size(100, 22)
$lblBeState.TextAlign = "MiddleRight"
$panelStatus.Controls.Add($lblBeState)

function New-FlatButton {
    param([string]$Text, [int]$X, [int]$Y, [int]$W, [int]$H, [System.Drawing.Color]$Bg)
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $Text
    $b.Location = New-Object System.Drawing.Point($X, $Y)
    $b.Size = New-Object System.Drawing.Size($W, $H)
    $b.BackColor = $Bg
    $b.ForeColor = [System.Drawing.Color]::White
    $b.FlatStyle = "Flat"
    $b.FlatAppearance.BorderSize = 0
    $b.Font = New-Object System.Drawing.Font("Segoe UI", 10, [System.Drawing.FontStyle]::Bold)
    $b.Cursor = [System.Windows.Forms.Cursors]::Hand
    return $b
}

# Primary ON / OFF Buttons
$btnOn  = New-FlatButton -Text "TURN ON"  -X 20  -Y 176 -W 186 -H 46 -Bg $GreenBtn
$btnOff = New-FlatButton -Text "TURN OFF" -X 218 -Y 176 -W 186 -H 46 -Bg $RedBtn
$form.Controls.Add($btnOn)
$form.Controls.Add($btnOff)

# Secondary Utility Buttons
$btnOpen    = New-FlatButton -Text "Open App"  -X 20  -Y 232 -W 148 -H 36 -Bg $BlueBtn
$btnRestart = New-FlatButton -Text "Restart"   -X 176 -Y 232 -W 110 -H 36 -Bg $SlateBtn
$btnLogs    = New-FlatButton -Text "View Logs" -X 294 -Y 232 -W 110 -H 36 -Bg $SlateBtn
$btnOpen.Font    = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)
$btnRestart.Font = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)
$btnLogs.Font    = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($btnOpen)
$form.Controls.Add($btnRestart)
$form.Controls.Add($btnLogs)

# Footer Note
$lblFooter = New-Object System.Windows.Forms.Label
$lblFooter.Text = "Checking server status..."
$lblFooter.Font = New-Object System.Drawing.Font("Segoe UI", 8.5)
$lblFooter.ForeColor = $TextMuted
$lblFooter.Location = New-Object System.Drawing.Point(20, 280)
$lblFooter.Size = New-Object System.Drawing.Size(384, 30)
$form.Controls.Add($lblFooter)

$script:busy = $false

$refreshStatus = {
    if ($script:busy) { return }
    $feOnline = Test-PortOnline -Port $FrontendPort
    $beOnline = Test-PortOnline -Port $BackendPort

    if ($feOnline) {
        $lblFeState.Text = "$DotChar ONLINE"
        $lblFeState.ForeColor = $GreenText
    } else {
        $lblFeState.Text = "$DotChar OFFLINE"
        $lblFeState.ForeColor = $RedText
    }

    if ($beOnline) {
        $lblBeState.Text = "$DotChar ONLINE"
        $lblBeState.ForeColor = $GreenText
    } else {
        $lblBeState.Text = "$DotChar OFFLINE"
        $lblBeState.ForeColor = $RedText
    }

    $btnOn.Enabled = -not ($feOnline -and $beOnline)
    $btnOn.BackColor = if ($btnOn.Enabled) { $GreenBtn } else { [System.Drawing.Color]::FromArgb(30, 64, 55) }

    $btnOff.Enabled = ($feOnline -or $beOnline)
    $btnOff.BackColor = if ($btnOff.Enabled) { $RedBtn } else { [System.Drawing.Color]::FromArgb(76, 29, 44) }

    $btnOpen.Enabled = $feOnline
    $btnOpen.BackColor = if ($feOnline) { $BlueBtn } else { [System.Drawing.Color]::FromArgb(30, 58, 76) }

    if ($feOnline -and $beOnline) {
        $lblFooter.Text = "Both servers are ON ($AppUrl). Closing this window keeps them running in background."
    } elseif ($feOnline -or $beOnline) {
        $lblFooter.Text = "Only one server is running. Click TURN ON to start the other or TURN OFF to stop."
    } else {
        $lblFooter.Text = "Servers are OFF. Click TURN ON whenever you want to launch Smart Navigator."
    }
}

$btnOn.Add_Click({
    $script:busy = $true
    $btnOn.Enabled = $false
    $btnOff.Enabled = $false
    $btnRestart.Enabled = $false
    $lblFooter.Text = "Starting FastAPI backend & Vite frontend..."
    [System.Windows.Forms.Application]::DoEvents()

    $errs = Start-AppServers
    if ($errs.Count -gt 0) {
        [System.Windows.Forms.MessageBox]::Show(($errs -join "`r`n"), "Smart Navigator Server", "OK", "Error") | Out-Null
    } else {
        $deadline = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $deadline) {
            if ((Test-PortOnline -Port $BackendPort) -and (Test-PortOnline -Port $FrontendPort)) { break }
            Start-Sleep -Milliseconds 250
            [System.Windows.Forms.Application]::DoEvents()
        }
    }

    $btnRestart.Enabled = $true
    $script:busy = $false
    & $refreshStatus
})

$btnOff.Add_Click({
    $script:busy = $true
    $btnOn.Enabled = $false
    $btnOff.Enabled = $false
    $btnRestart.Enabled = $false
    $lblFooter.Text = "Stopping backend & frontend servers..."
    [System.Windows.Forms.Application]::DoEvents()

    Stop-AppServers
    Start-Sleep -Milliseconds 500

    $btnRestart.Enabled = $true
    $script:busy = $false
    & $refreshStatus
})

$btnRestart.Add_Click({
    $script:busy = $true
    $btnOn.Enabled = $false
    $btnOff.Enabled = $false
    $btnRestart.Enabled = $false
    $lblFooter.Text = "Restarting servers..."
    [System.Windows.Forms.Application]::DoEvents()

    Stop-AppServers
    Start-Sleep -Milliseconds 600
    $errs = Start-AppServers
    if ($errs.Count -gt 0) {
        [System.Windows.Forms.MessageBox]::Show(($errs -join "`r`n"), "Smart Navigator Server", "OK", "Error") | Out-Null
    } else {
        $deadline = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $deadline) {
            if ((Test-PortOnline -Port $BackendPort) -and (Test-PortOnline -Port $FrontendPort)) { break }
            Start-Sleep -Milliseconds 250
            [System.Windows.Forms.Application]::DoEvents()
        }
    }

    $btnRestart.Enabled = $true
    $script:busy = $false
    & $refreshStatus
})

$btnOpen.Add_Click({
    Start-Process $AppUrl | Out-Null
})

$btnLogs.Add_Click({
    Start-Process "explorer.exe" $LogsDir | Out-Null
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1500
$timer.Add_Tick($refreshStatus)
$timer.Start()

$form.Add_Shown({
    & $refreshStatus
    $form.Activate()
})

$form.Add_FormClosed({
    $timer.Stop()
    $timer.Dispose()
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
})

[void]$form.ShowDialog()
