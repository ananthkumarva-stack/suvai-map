# Installs the newest tested version (the "live" branch). Goes back if it does not start.
#   update.ps1          checks once
#   update.ps1 -Watch   checks every minute (install.ps1 starts this when you sign in)
param([switch]$Watch)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$bad = Join-Path $root ".deploy-bad"
function Log($m) { $l = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $m; Write-Host $l; Add-Content (Join-Path $root "update.log") $l }

if ($Watch) {
  # Only one watcher at a time. The script is read again each round, so it updates itself too.
  $mutex = New-Object System.Threading.Mutex($false, "Local\suvai-map-update")
  try { $mine = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $mine = $true }
  if (-not $mine) { exit 0 }
  while ($true) {
    try { & $PSCommandPath } catch { Log "Check failed: $_" }
    Start-Sleep -Seconds 60
  }
}

docker info *> $null
if ($LASTEXITCODE -ne 0) { return }   # Docker Desktop is still starting
git fetch -q origin live
if ($LASTEXITCODE -ne 0) { Log "Could not reach GitHub, will try again"; return }
$want = "$(git rev-parse origin/live)".Trim()
$have = "$(git rev-parse HEAD)".Trim()
if ($want -eq $have) { return }
if ((Test-Path $bad) -and ("$(Get-Content $bad)".Trim() -eq $want)) { return }

Log "Updating to $want"
git checkout -q --detach $want
if ($LASTEXITCODE -ne 0) { Log "Files here were edited by hand. Undo those edits: git status"; return }
$env:APP_VERSION = $want
docker compose build -q
if ($LASTEXITCODE -ne 0) {
  Log "Build failed, will try again. The old version is still running"
  git checkout -q --detach $have
  return
}
docker compose up -d --wait --wait-timeout 90
if ($LASTEXITCODE -eq 0) {
  if (Test-Path $bad) { Remove-Item $bad }
  Log "Now running $want"
  docker image prune -f --filter label=app=suvai-map | Out-Null
} else {
  Log "The new version did not start. Going back to $have"
  Set-Content $bad $want
  git checkout -q --detach $have
  $env:APP_VERSION = $have
  docker compose up -d --build --wait --wait-timeout 90
  if ($LASTEXITCODE -eq 0) { Log "Back on $have" }
}
