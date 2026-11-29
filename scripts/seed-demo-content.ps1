# Seeds demo content through the public API so an empty deployment has a real feed.
# Idempotent per account: existing accounts are logged into, not duplicated.
#
#   powershell -File scripts/seed-demo-content.ps1 -BaseUrl https://studnet-api.fly.dev
param(
  [Parameter(Mandatory = $true)][string]$BaseUrl,
  [string]$Password = 'SeedDemo123!'
)

$ErrorActionPreference = 'Stop'
$api = ($BaseUrl.TrimEnd('/')) + '/api/v1'
$tmp = Join-Path $env:TEMP 'studnet-seed'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

function Call-Api {
  param([string]$Method, [string]$Path, $Body, [string]$Jar)
  $args = @('-s', '-o', "$tmp\body.json", '-w', '%{http_code}', '-X', $Method, "$api$Path")
  if ($Jar) { $args += @('-b', $Jar, '-c', $Jar) }
  if ($null -ne $Body) {
    $file = "$tmp\req.json"
    ($Body | ConvertTo-Json -Compress -Depth 5) | Set-Content -Path $file -Encoding ASCII -NoNewline
    $args += @('-H', 'content-type: application/json', '--data-binary', "@$file")
  }
  $code = & curl.exe @args
  $raw = Get-Content "$tmp\body.json" -Raw -ErrorAction SilentlyContinue
  $json = $null
  if ($raw) { try { $json = $raw | ConvertFrom-Json } catch { } }
  return @{ code = [int]$code; json = $json }
}

$people = @(
  @{ name = 'Amara Okafor'; email = 'amara.okafor@studnet.demo' },
  @{ name = 'Liam Chen';    email = 'liam.chen@studnet.demo' },
  @{ name = 'Sofia Rossi';  email = 'sofia.rossi@studnet.demo' }
)

$accounts = @()
foreach ($p in $people) {
  $jar = Join-Path $tmp ("jar-" + ($p.email -replace '[^a-z0-9]', '') + ".txt")
  $r = Call-Api -Method POST -Path '/auth/register' -Jar $jar `
    -Body @{ email = $p.email; password = $Password; displayName = $p.name }
  if ($r.code -ne 201) {
    $r = Call-Api -Method POST -Path '/auth/login' -Jar $jar -Body @{ email = $p.email; password = $Password }
  }
  if ($r.code -ne 200 -and $r.code -ne 201) { Write-Warning "$($p.name): auth failed ($($r.code))"; continue }
  $me = Call-Api -Method GET -Path '/content/me' -Jar $jar
  $accounts += [pscustomobject]@{ name = $p.name; email = $p.email; jar = $jar; id = $me.json.data.id; handle = $me.json.data.handle }
  Write-Host "account ready: $($p.name) ($($me.json.data.handle))"
}

if ($accounts.Count -lt 2) { throw 'Need at least two accounts to seed content.' }

$posts = @(
  @{ who = 0; type = 'PROJECT';  hashtags = @('FinalYearProject', 'BuildInPublic'); body = 'Shipped my final-year project: a study-group matcher for my department. Next.js on the front, Postgres behind it. Looking for three beta testers this week.' },
  @{ who = 1; type = 'ACADEMIC'; hashtags = @('MachineLearning', 'StudyNotes');  body = 'Wrote up 40 pages of notes on gradient boosting from this term. Free to anyone on my programme, just reply and I will send them over.' },
  @{ who = 2; type = 'CAMPUS';   hashtags = @('Careers', 'Internships');        body = 'Career fair is Thursday in the main hall. Bring ten printed CVs, two alumni from consulting firms are hosting a booth from 10am.' },
  @{ who = 1; type = 'GENERAL';  hashtags = @('Certifications');               body = 'Anyone else revising for the cloud practitioner exam? Happy to run a weekly study call if a few of us are in.' }
)

$created = @()
foreach ($p in $posts) {
  $acct = $accounts[$p.who]
  $r = Call-Api -Method POST -Path '/content/posts' -Jar $acct.jar `
    -Body @{ body = $p.body; type = $p.type; hashtags = $p.hashtags }
  if ($r.code -eq 201) { $created += $r.json.data; Write-Host "post by $($acct.name)" }
  else { Write-Warning "post by $($acct.name) failed ($($r.code))" }
}

$feed = Call-Api -Method GET -Path '/content/feed' -Jar $accounts[0].jar
$feedPosts = @($feed.json.data)
Write-Host "feed now returns $($feedPosts.Count) post(s)"

if ($feedPosts.Count -ge 2) {
  $liked = Call-Api -Method POST -Path "/content/posts/$($feedPosts[0].id)/like" -Jar $accounts[1].jar
  $saved = Call-Api -Method POST -Path "/content/posts/$($feedPosts[0].id)/save" -Jar $accounts[2].jar
  $reply = Call-Api -Method POST -Path "/content/posts/$($feedPosts[0].id)/replies" -Jar $accounts[1].jar `
    -Body @{ body = 'Would love a copy of the notes, sending you a message now.' }
  Write-Host "like=$($liked.code) save=$($saved.code) reply=$($reply.code)"
}

foreach ($pair in @(@(0, 1), @(1, 2))) {
  $a = $accounts[$pair[0]]
  $b = $accounts[$pair[1]]
  $fh = Call-Api -Method POST -Path "/content/people/$($b.handle)/follow" -Jar $a.jar
  Write-Host "follow $($a.name) -> $($b.name): $($fh.code)"
}

$convo = Call-Api -Method POST -Path '/content/conversations' -Jar $accounts[0].jar `
  -Body @{ participantId = $accounts[1].id }
if ($convo.code -eq 201 -and $convo.json.data.id) {
  $cid = $convo.json.data.id
  foreach ($text in @('Hey Liam, still have those gradient boosting notes?', 'Sending them over tonight. Do you want the slides too?')) {
    $m = Call-Api -Method POST -Path "/content/conversations/$cid/messages" -Jar $accounts[0].jar -Body @{ body = $text }
    Write-Host "message ($($m.code)): $text"
  }
} else {
  Write-Warning "conversation not created ($($convo.code))"
}

Write-Host ''
Write-Host "Seed complete against $api"
Write-Host ("accounts: " + ($accounts | ForEach-Object { $_.handle }) -join ', ')
