# Genera data/grandvalira.json a partir de:
#  - OpenStreetMap (Overpass): geometria y topologia de pistas y remontes, WC
#  - Mapa oficial de Grandvalira: nombres oficiales, dificultad, horarios de remontes,
#    restaurantes y puestos de asistencia medica
# Uso:  powershell -ExecutionPolicy Bypass -File tools\build-data.ps1
param([string]$OsmFile = "")

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$cacheDir = Join-Path $root "tools\cache"
New-Item -ItemType Directory -Force $cacheDir | Out-Null
$ua = "ski-route-planner/0.1"
$inv = [Globalization.CultureInfo]::InvariantCulture

function Get-WithRetry($uri, $out, $body = $null) {
  for ($i = 1; $i -le 6; $i++) {
    try {
      if ($body) { Invoke-WebRequest -Uri $uri -Method Post -Body $body -UserAgent $ua -TimeoutSec 200 -OutFile $out -UseBasicParsing }
      else { Invoke-WebRequest -Uri $uri -UserAgent $ua -TimeoutSec 120 -OutFile $out -UseBasicParsing }
      if ((Get-Item $out).Length -gt 2000) { return }
    } catch { Write-Host "  reintento $i ($($_.Exception.Message))" }
    Start-Sleep (10 * $i)
  }
  throw "No se pudo descargar $uri"
}

# ---------- 1. Descargas ----------
$bbox = "42.50,1.555,42.62,1.765"
$osmPath = Join-Path $cacheDir "osm.json"
if ($OsmFile) { Copy-Item $OsmFile $osmPath -Force }
else {
  Write-Host "Descargando OpenStreetMap..."
  $q = @"
[out:json][timeout:150];
(
  way["piste:type"~"^(downhill|connection)$"]($bbox);
  way["aerialway"~"^(gondola|cable_car|chair_lift|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet)$"]($bbox);
  node["amenity"="toilets"]($bbox);
  way["amenity"="toilets"]($bbox);
);
out geom;
"@
  Get-WithRetry "https://overpass-api.de/api/interpreter" $osmPath @{ data = $q }
}
$offMap = Join-Path $cacheDir "official-map.json"
$offPoi = Join-Path $cacheDir "official-pois.json"
Write-Host "Descargando mapa oficial..."
Get-WithRetry "https://grandvalira-2dmap.grandvaliraresorts.com/assets/maps/grandvalira/grandvalira.json" $offMap
Get-WithRetry "https://grandvalira-2dmap.grandvaliraresorts.com/assets/maps/grandvalira/pois-grandvalira.json" $offPoi

$osm = (Get-Content $osmPath -Raw -Encoding UTF8 | ConvertFrom-Json).elements
$official = @(); foreach ($x in (Get-Content $offMap -Raw -Encoding UTF8 | ConvertFrom-Json)) { $official += $x }
$pois = @(); foreach ($x in (Get-Content $offPoi -Raw -Encoding UTF8 | ConvertFrom-Json)) { $pois += $x }

# ---------- utilidades ----------
$latRef = 42.55
$mLat = 111320.0; $mLon = 111320.0 * [Math]::Cos($latRef * [Math]::PI / 180)
function Dist($la1, $lo1, $la2, $lo2) { $dy = ($la1 - $la2) * $mLat; $dx = ($lo1 - $lo2) * $mLon; [Math]::Sqrt($dx * $dx + $dy * $dy) }
function Norm([string]$s) {
  if (-not $s) { return "" }
  $n = $s.Trim().ToLowerInvariant().Normalize([Text.NormalizationForm]::FormD)
  $sb = New-Object Text.StringBuilder
  foreach ($ch in $n.ToCharArray()) { if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne 'NonSpacingMark') { [void]$sb.Append($ch) } }
  ($sb.ToString() -replace "[^a-z0-9 ]", " " -replace "\s+", " ").Trim()
}
function R5($v) { [Math]::Round([double]$v, 5) }

# ---------- 2. Indice espacial de lineas oficiales (pistas y remontes) ----------
$cell = 40.0
function CellKey($lat, $lon) { "{0}_{1}" -f [Math]::Floor($lat * $mLat / $cell), [Math]::Floor($lon * $mLon / $cell) }
function Build-Index($features) {
  $idx = @{}
  foreach ($f in $features) {
    $cs = $f.geometry.coordinates
    for ($k = 0; $k -lt $cs.Count - 1; $k++) {
      $a = $cs[$k]; $b = $cs[$k + 1]
      $len = Dist $a[1] $a[0] $b[1] $b[0]
      $steps = [Math]::Max(1, [Math]::Ceiling($len / 15))
      for ($t = 0; $t -le $steps; $t++) {
        $lat = $a[1] + ($b[1] - $a[1]) * $t / $steps; $lon = $a[0] + ($b[0] - $a[0]) * $t / $steps
        $key = CellKey $lat $lon
        if (-not $idx.ContainsKey($key)) { $idx[$key] = New-Object Collections.Generic.List[object] }
        $idx[$key].Add(@($lat, $lon, $f))
      }
    }
  }
  $idx
}
function Match-Line($geometry, $idx, $maxD) {
  $votes = @{}; $feat = @{}
  foreach ($g in $geometry) {
    $cy = [Math]::Floor($g.lat * $mLat / $cell); $cx = [Math]::Floor($g.lon * $mLon / $cell)
    $best = @{}
    for ($dy = -1; $dy -le 1; $dy++) { for ($dx = -1; $dx -le 1; $dx++) {
      $key = "{0}_{1}" -f ($cy + $dy), ($cx + $dx)
      if ($idx.ContainsKey($key)) { foreach ($p in $idx[$key]) {
        $d = Dist $g.lat $g.lon $p[0] $p[1]
        if ($d -le $maxD) { $id = $p[2].properties.id; if (-not $best.ContainsKey($id) -or $best[$id] -gt $d) { $best[$id] = $d; $feat[$id] = $p[2] } }
      } }
    } }
    foreach ($id in $best.Keys) { $votes[$id] = 1 + [int]$votes[$id] }
  }
  if ($votes.Count -eq 0) { return $null }
  $top = $votes.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
  if ($top.Value -lt [Math]::Max(2, 0.4 * $geometry.Count)) { return $null }
  $feat[$top.Key]
}

$offSlopes = $official | Where-Object { $_.properties.element_type -eq 'slope' -and $_.geometry.type -eq 'LineString' }
$offLifts = $official | Where-Object { $_.properties.element_type -eq 'lift' -and $_.geometry.type -eq 'LineString' }
Write-Host "Indexando mapa oficial ($($offSlopes.Count) pistas, $($offLifts.Count) remontes)..."
$slopeIdx = Build-Index $offSlopes
$liftIdx = Build-Index $offLifts
$difMap = @{ 0 = 'novice'; 1 = 'easy'; 2 = 'intermediate'; 3 = 'advanced' }

# ---------- 3. Pistas ----------
$pistes = New-Object Collections.Generic.List[object]
$areas = New-Object Collections.Generic.List[object]
$matched = 0
foreach ($w in ($osm | Where-Object { $_.type -eq 'way' -and $_.tags.'piste:type' })) {
  $t = $w.tags
  $coords = @($w.geometry | ForEach-Object { , @((R5 $_.lat), (R5 $_.lon)) })
  $dif = $t.'piste:difficulty'
  $isArea = ($t.area -eq 'yes') -or ($w.nodes[0] -eq $w.nodes[-1] -and $t.'piste:type' -eq 'downhill' -and $w.nodes.Count -gt 3 -and $t.area -ne 'no')
  if ($isArea) { $areas.Add([ordered]@{ d = $dif; c = $coords }); continue }
  $name = if ($t.'piste:name') { $t.'piste:name' } else { $t.name }
  $off = Match-Line $w.geometry $slopeIdx 35
  $o = [ordered]@{ i = $w.id; k = $t.'piste:type'; n = $name; d = $dif; nd = $w.nodes; c = $coords }
  if ($off) {
    $matched++
    $o.on = $off.properties.name_es
    $o.sec = $off.properties.zone
    $od = $off.properties.slope_difficulty
    if ($null -ne $od -and $od -ne '') { $o.od = $difMap[[int]$od] }
    if (-not $o.n) { $o.n = $off.properties.name_es }
  }
  if ($t.oneway -eq 'no') { $o.bi = 1 }
  $pistes.Add($o)
}
Write-Host "Pistas: $($pistes.Count) (con nombre oficial: $matched), areas: $($areas.Count)"

# ---------- 4. Remontes ----------
$lifts = New-Object Collections.Generic.List[object]
$offLiftByName = @{}; foreach ($f in $offLifts) { $offLiftByName[(Norm $f.properties.name_es)] = $f }
$lm = 0
foreach ($w in ($osm | Where-Object { $_.type -eq 'way' -and $_.tags.aerialway })) {
  $t = $w.tags
  $coords = @($w.geometry | ForEach-Object { , @((R5 $_.lat), (R5 $_.lon)) })
  $off = $null
  if ($t.name -and $offLiftByName.ContainsKey((Norm $t.name))) { $off = $offLiftByName[(Norm $t.name)] }
  if (-not $off) { $off = Match-Line $w.geometry $liftIdx 30 }
  $o = [ordered]@{ i = $w.id; t = $t.aerialway; n = $t.name; nd = $w.nodes; c = $coords }
  if ($t.duration) { $o.dur = $t.duration }
  if ($off) {
    $lm++
    $o.on = $off.properties.name_es
    if (-not $o.n) { $o.n = $o.on }
    $h1 = $off.properties.start_name; $h2 = $off.properties.end_name
    if ($h1 -match '^\d{1,2}[.:]\d{2}' -and $h2 -match '^\d{1,2}[.:]\d{2}') { $o.h = @(($h1 -replace 'h', '' -replace '\.', ':'), ($h2 -replace 'h', '' -replace '\.', ':')) }
  }
  $lifts.Add($o)
}
Write-Host "Remontes: $($lifts.Count) (con nombre oficial: $lm)"

# ---------- 5. Servicios ----------
$out = New-Object Collections.Generic.List[object]
$typeMap = @{ restaurant = 'food'; fast_food = 'food'; selfservice = 'food'; bar = 'food'; medicalservice = 'aid' }
foreach ($p in $pois) {
  $et = $p.properties.element_type
  if ($typeMap.ContainsKey($et)) {
    $c = $p.geometry.coordinates
    $out.Add([ordered]@{ t = $typeMap[$et]; n = $p.properties.name_es; lat = (R5 $c[1]); lon = (R5 $c[0]) })
  }
}
# WC de OSM, solo si estan cerca de pistas o remontes (<250 m)
$allPts = New-Object Collections.Generic.List[object]
foreach ($p in $pistes) { foreach ($c in $p.c) { $allPts.Add($c) } }
foreach ($l in $lifts) { $allPts.Add($l.c[0]); $allPts.Add($l.c[-1]) }
foreach ($e in ($osm | Where-Object { $_.tags.amenity -eq 'toilets' })) {
  if ($e.type -eq 'node') { $lat = $e.lat; $lon = $e.lon } else { $lat = ($e.geometry | Measure-Object lat -Average).Average; $lon = ($e.geometry | Measure-Object lon -Average).Average }
  $near = $false
  foreach ($c in $allPts) { if ((Dist $lat $lon $c[0] $c[1]) -lt 250) { $near = $true; break } }
  if ($near) { $out.Add([ordered]@{ t = 'wc'; n = $(if ($e.tags.name) { $e.tags.name } else { 'WC' }); lat = (R5 $lat); lon = (R5 $lon) }) }
}
Write-Host "Servicios: $(($out | Where-Object t -eq 'food').Count) restauracion, $(($out | Where-Object t -eq 'aid').Count) asistencia, $(($out | Where-Object t -eq 'wc').Count) WC"

# ---------- 6. Escritura ----------
$data = [ordered]@{
  generated = (Get-Date).ToString("yyyy-MM-dd")
  attribution = "Datos (c) colaboradores de OpenStreetMap (ODbL) y mapa oficial de Grandvalira"
  pistes = $pistes; lifts = $lifts; areas = $areas; pois = $out
}
$dest = Join-Path $root "data\grandvalira.json"
New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
$json = $data | ConvertTo-Json -Depth 8 -Compress
[IO.File]::WriteAllText($dest, $json, (New-Object Text.UTF8Encoding $false))
Write-Host "Escrito $dest ($([Math]::Round((Get-Item $dest).Length / 1KB)) KB)"
