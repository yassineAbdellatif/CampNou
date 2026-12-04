# Concurrency + security demo against a running stack (docker compose up --build).
# Usage: $env:FIREBASE_API_KEY="<web api key>"; .\scripts\demo.ps1
# Uses two Firebase email/password users (created on first run; override the password with $env:DEMO_PASSWORD).
$key = $env:FIREBASE_API_KEY
if (-not $key) { throw "Set FIREBASE_API_KEY first" }
$pw = if ($env:DEMO_PASSWORD) { $env:DEMO_PASSWORD } else { "Test1234!" }
$base = "http://localhost:3000"

function Get-Token($email) {
  $body = @{ email = $email; password = $pw; returnSecureToken = $true } | ConvertTo-Json
  try { (Invoke-RestMethod -Method Post -Uri "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$key" -ContentType application/json -Body $body).idToken }
  catch { (Invoke-RestMethod -Method Post -Uri "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$key" -ContentType application/json -Body $body).idToken }
}
function Call($method, $url, $token) {
  try {
    $r = Invoke-WebRequest -Method $method -Uri $url -Headers @{ Authorization = "Bearer $token" } -UseBasicParsing
    [pscustomobject]@{ Code = [int]$r.StatusCode; Body = ($r.Content | ConvertFrom-Json) }
  } catch { [pscustomobject]@{ Code = [int]$_.Exception.Response.StatusCode; Body = $null } }
}

$t1 = Get-Token "fan1@campnou.test"; $t2 = Get-Token "fan2@campnou.test"
$target = $null; $seat = $null
$events = Invoke-RestMethod "$base/events"
foreach ($e in $events) {
  $seats = Invoke-RestMethod "$base/events/$($e.id)/seats"
  $free = $seats | Where-Object status -eq AVAILABLE | Select-Object -First 1
  if ($free) { $target = $e; $seat = $free.seatId; break }
}
if (-not $target) { throw "No event with an available seat" }
"Racing 6 requests for seat $seat of '$($target.name)'"

$jobs = foreach ($t in @($t1, $t2, $t1, $t2, $t1, $t2)) {
  Start-Job {
    param($t, $u, $s)
    try {
      $r = Invoke-WebRequest -Method Post -Uri $u -UseBasicParsing -ContentType application/json `
        -Headers @{ Authorization = "Bearer $t"; "Idempotency-Key" = [guid]::NewGuid().ToString() } -Body (@{ seatId = $s } | ConvertTo-Json)
      "201 " + $r.Content
    } catch { [string][int]$_.Exception.Response.StatusCode }
  } -ArgumentList $t, "$base/events/$($target.id)/reservations", $seat
}
$results = $jobs | Receive-Job -Wait
"Status codes: " + (($results | ForEach-Object { ($_ -split " ")[0] }) -join ", ") + "   (expected: exactly one 201, the rest 409)"

$reservation = (($results | Where-Object { $_ -like "201 *" }) -replace "^201 ", "" | ConvertFrom-Json)
$owner, $other = if ((Call Post "$base/reservations/$($reservation.reservationId)/purchase" $t1).Code -eq 201) { $t1, $t2 } else { $t2, $t1 }
"Other user buying it -> " + (Call Post "$base/reservations/$($reservation.reservationId)/purchase" $other).Code + "   (expected 403)"
"Forged token -> " + (Call Get "$base/users/me/tickets" "forged.token.value").Code + "   (expected 401)"
"Owner tickets: " + (Call Get "$base/users/me/tickets" $owner).Body.Count + ", other user tickets: " + (Call Get "$base/users/me/tickets" $other).Body.Count
