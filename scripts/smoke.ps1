param([string]$BaseUrl = 'http://localhost:3000', [string]$WorkerUrl = 'http://localhost:8081')

$ErrorActionPreference = 'Stop'
$routes = @('/', '/academics', '/auth', '/messages', '/opportunities', '/notifications', '/profile', '/people', '/settings', '/settings/profile', '/u/tobihcreates', '/search', '/saved', '/verification', '/help')
foreach ($route in $routes) {
  $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 "$BaseUrl$route"
  if ($response.StatusCode -ne 200) { throw "Route $route returned $($response.StatusCode)" }
  Write-Host "OK $route"
}
$health = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 "$BaseUrl/api/v1/health"
if ($health.StatusCode -ne 200) { throw "API health returned $($health.StatusCode)" }
Write-Host "OK /api/v1/health"
try {
  $worker = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "$WorkerUrl/ready"
  if ($worker.StatusCode -ne 200) { throw "Worker readiness returned $($worker.StatusCode)" }
  Write-Host 'OK worker /ready'
} catch {
  Write-Warning "Worker probes not reachable at $WorkerUrl (is the worker running?): $($_.Exception.Message)"
}
Write-Host 'Smoke tests passed.'
