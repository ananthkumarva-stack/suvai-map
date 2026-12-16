# One-time setup on Windows: starts the app, and checks for updates every minute while you are signed in.
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$envFile = Join-Path $root ".env"
if (-not (Test-Path $envFile)) {
  $bytes = New-Object byte[] 12
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $pw = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  $text = [IO.File]::ReadAllText((Join-Path $root ".env.example")) -replace "(?m)^ADMIN_PASSWORD=[^\r\n]*", "ADMIN_PASSWORD=$pw"
  [IO.File]::WriteAllText($envFile, $text)   # no byte-order mark: Docker would misread the first line
  Write-Host "Made .env with a random ADMIN_PASSWORD. Open the file to see it."
}
$env:APP_VERSION = "$(git rev-parse HEAD)".Trim()
docker compose up -d --build --wait --wait-timeout 90
if ($LASTEXITCODE -ne 0) { Write-Host "The app did not start. Is Docker Desktop running? See the messages above."; exit 1 }

$run = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\deploy\update.ps1`" -Watch"
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath("Startup")) "Suvai map updater.lnk"))
$link.TargetPath = "powershell.exe"; $link.Arguments = $run; $link.WorkingDirectory = $root; $link.WindowStyle = 7
$link.Save()
Start-Process powershell.exe -ArgumentList $run -WindowStyle Hidden
$port = (Select-String -Path $envFile -Pattern "^PORT_ON_HOST=(\d+)").Matches[0].Groups[1].Value
Write-Host "Running. Open http://localhost:$port"
