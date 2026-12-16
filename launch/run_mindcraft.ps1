# Start an unmodified Mindcraft checkout against a (modded) world through the preload.
# Nothing in Mindcraft is edited: the layer is injected with NODE_OPTIONS.
param(
  [Parameter(Mandatory = $true)][string]$Mindcraft,  # path to the Mindcraft checkout
  [Parameter(Mandatory = $true)][string]$Profile,    # path to the bot profile (.json)
  [string]$Port = "25565",
  [string]$Version = "1.20.1",
  [string]$Modded = "1",                             # 1: Forge FML3 server, 0: vanilla (skills only)
  [string]$Pack = "",                                # registry pack (arena_registry.json) for this modpack
  [string]$Mods = "",                                # the instance's mods folder (optional)
  [string]$InitFile = "",                            # text file with the first system message to the bot
  [string]$Insecure = "0",                           # 1: let the model run its own code (!newAction); needed for bot.arena skills
  [string]$ApiKey = "unused",                        # what Mindcraft sends as the OpenAI key (a local shim ignores it)
  [string]$Node = "",                                # folder with node.exe to put first on PATH (optional)
  [string]$Log = "$PSScriptRoot\..\logs\mindcraft.log"
)
if ($Node) { $env:Path = "$Node;" + $env:Path }
New-Item -ItemType Directory -Force (Split-Path $Log) | Out-Null
$env:OPENAI_API_KEY = $ApiKey
if ($Modded -eq "1") { $env:ARENA_MODCOMPAT = "fml3"; $env:ARENA_MODCOMPAT_LOG = "1" }
if ($Mods) { $env:ARENA_MODS_DIR = $Mods }
if ($Pack -and (Test-Path $Pack)) { $env:ARENA_REGISTRY_FILE = $Pack }
$env:NODE_OPTIONS = "--require=" + (Resolve-Path "$PSScriptRoot\..\modcompat\preload.cjs")
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$init = "You have joined a Minecraft world as a teammate of the human players. Say a short hello."
if ($InitFile -and (Test-Path $InitFile)) { $init = (Get-Content $InitFile -Raw -Encoding UTF8).Trim() }
$settings = @{
    profiles = @($Profile)
    port = [int]$Port
    minecraft_version = $Version
    init_message = $init
    load_memory = $true
    allow_vision = $false
    render_bot_view = $false
    allow_insecure_coding = ($Insecure -eq "1")
}
$env:SETTINGS_JSON = ($settings | ConvertTo-Json -Compress)
Set-Location $Mindcraft
"start $(Get-Date -Format HH:mm:ss) port=$Port version=$Version" | Out-File -Encoding utf8 $Log
& node main.js 2>&1 | Out-File -Append -Encoding utf8 $Log
"exit $LASTEXITCODE" | Out-File -Append -Encoding utf8 $Log
