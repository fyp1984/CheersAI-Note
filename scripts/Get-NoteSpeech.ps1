# Run from the extracted test kit. Only the five streaming speech assets are fetched.
$ErrorActionPreference = 'Stop'
$manifest = Join-Path $PSScriptRoot 'manifest.json'
if (!(Test-Path $manifest)) { $manifest = Join-Path $PSScriptRoot '../models/manifest.json' }
$models = (Get-Content -Raw -Encoding UTF8 $manifest | ConvertFrom-Json).models
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CheersAI-Note-Resources'
$files = @('zipformer/decoder-epoch-99-avg-1.int8.onnx','zipformer/encoder-epoch-99-avg-1.int8.onnx',
  'zipformer/joiner-epoch-99-avg-1.int8.onnx','zipformer/tokens.txt','silero_vad.onnx')
foreach ($name in $files) {
  $items = @($models | Where-Object { $_.path -eq $name })
  if ($items.Count -ne 1) { throw "Missing entry for $name" }
  $item = $items[0]
  if ($item.url -notmatch '^https://(huggingface\.co/|github\.com/k2-fsa/sherpa-onnx/releases/download/)' -or $item.sha256 -notmatch '^[0-9a-f]{64}$') { throw "Invalid manifest for $name" }
  $dest = Join-Path $root "models/$name"
  if ((Test-Path -LiteralPath $dest -PathType Leaf) -and (Get-FileHash -LiteralPath $dest).Hash -eq $item.sha256) { continue }
  New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
  $tmp = "$dest.$([guid]::NewGuid()).part"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $item.url -OutFile $tmp
    if ((Get-FileHash -LiteralPath $tmp).Hash -ne $item.sha256) { throw "Checksum mismatch for $name" }
    Move-Item -LiteralPath $tmp -Destination $dest -Force
  } finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp }
  }
}
Write-Output "Select this folder in Settings > Core plugins: $root"
