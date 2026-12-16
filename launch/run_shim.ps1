# Start the Responses shim (tools/responses_shim.js) in front of a gateway that only serves streaming /v1/responses.
# The API key is read from a file by the shim itself and is never printed.
param(
  [Parameter(Mandatory = $true)][string]$Upstream,   # e.g. https://example.com/v1
  [Parameter(Mandatory = $true)][string]$KeyFile,    # text file with the API key
  [string]$Port = "8790",
  [string]$Reasoning = "low",
  [string]$Node = "node",
  [string]$LogDir = "$PSScriptRoot\..\logs"
)
New-Item -ItemType Directory -Force $LogDir | Out-Null
$env:SHIM_UPSTREAM = $Upstream
$env:SHIM_KEY_FILE = $KeyFile
$env:SHIM_PORT = $Port
$env:SHIM_REASONING = $Reasoning
$env:SHIM_LOG = "$LogDir\shim.log"
& $Node "$PSScriptRoot\..\tools\responses_shim.js" 2>&1 | Out-File -Append -Encoding utf8 "$LogDir\shim_out.log"
