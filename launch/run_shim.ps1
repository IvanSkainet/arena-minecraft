# Start the Responses shim (tools/responses_shim.js) in front of a gateway that only serves streaming /v1/responses.
# The API key is read from a file by the shim itself and is never printed.
param(
  [Parameter(Mandatory = $true)][string]$Upstream,   # e.g. https://example.com/v1
  [Parameter(Mandatory = $true)][string]$KeyFile,    # text file with the API key
  [string]$Port = "8790",
  [string]$Reasoning = "low",                        # "" to send no reasoning setting
  [string]$Node = "node",
  [string]$LogDir = "$PSScriptRoot\..\logs"
)
$ErrorActionPreference = "Stop"
# The shim reads the key on every request: a wrong path would otherwise start a
# server that fails each call.
if (-not (Test-Path -LiteralPath $KeyFile -PathType Leaf)) { throw "Key file not found: $KeyFile" }
$KeyFile = (Resolve-Path -LiteralPath $KeyFile).Path
if (-not (Get-Content -LiteralPath $KeyFile -Raw).Trim()) { throw "Key file is empty: $KeyFile" }
$LogDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($LogDir)
New-Item -ItemType Directory -Force $LogDir | Out-Null
$env:SHIM_UPSTREAM = $Upstream
$env:SHIM_KEY_FILE = $KeyFile
$env:SHIM_PORT = $Port
if ($Reasoning) { $env:SHIM_REASONING = $Reasoning } else { Remove-Item Env:SHIM_REASONING -ErrorAction SilentlyContinue }
$env:SHIM_LOG = "$LogDir\shim.log"
$ErrorActionPreference = "Continue"
& $Node "$PSScriptRoot\..\tools\responses_shim.js" 2>&1 | ForEach-Object { "$_" } | Out-File -Append -Encoding utf8 "$LogDir\shim_out.log"
exit $LASTEXITCODE
