# Start an unmodified Mindcraft checkout against a (modded) world through the preload.
# Nothing in Mindcraft is edited: the layer is injected with NODE_OPTIONS.
# Relative paths are taken from the directory the script is called from.
param(
  [Parameter(Mandatory = $true)][string]$Mindcraft,  # path to the Mindcraft checkout
  [Parameter(Mandatory = $true)][Alias("Profile")][string]$BotProfile,  # -Profile: path to the bot profile (.json)
  [string]$Port = "25565",
  [string]$Version = "1.20.1",
  [string]$Modded = "1",                             # 1: Forge FML3 server, 0: vanilla (skills only)
  [string]$Pack = "",                                # registry pack (arena_registry.json) for this modpack
  [string]$Mods = "",                                # the instance's mods folder (optional)
  [string]$InitFile = "",                            # text file with the first system message to the bot
  [string]$SettingsFile = "",                        # JSON object with more Mindcraft settings (max_messages, num_examples, ...)
  [string]$Insecure = "0",                           # 1: let the model run its own code (!newAction); needed for bot.arena skills
  [string]$ApiKey = "unused",                        # what Mindcraft sends as the OpenAI key (a local shim ignores it)
  [string]$Node = "",                                # folder with node.exe to put first on PATH (optional)
  [string]$Log = "$PSScriptRoot\..\logs\mindcraft.log"
)
$ErrorActionPreference = "Stop"

# An existing file or folder as an absolute path; a wrong path stops the launch
# here instead of producing a bot that quietly runs without it.
function Resolve-Input([string]$Value, [string]$What) {
  if (-not (Test-Path -LiteralPath $Value)) { throw "$What not found: $Value" }
  return (Resolve-Path -LiteralPath $Value).Path
}
function Set-OrClear([string]$Name, [string]$Value) {
  if ($Value) { Set-Item -Path "Env:$Name" -Value $Value }
  else { Remove-Item -Path "Env:$Name" -ErrorAction SilentlyContinue }
}

# Everything is resolved before the working directory changes.
$Mindcraft = Resolve-Input $Mindcraft "Mindcraft checkout"
$BotProfile = Resolve-Input $BotProfile "Profile"
if ($Pack) { $Pack = Resolve-Input $Pack "Registry pack" }
if ($Mods) { $Mods = Resolve-Input $Mods "Mods folder" }
if ($InitFile) { $InitFile = Resolve-Input $InitFile "Init file" }
if ($SettingsFile) { $SettingsFile = Resolve-Input $SettingsFile "Settings file" }
if ($Node) { $Node = Resolve-Input $Node "Node folder" }
$preload = Resolve-Input "$PSScriptRoot\..\modcompat\preload.cjs" "Preload"
$Log = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Log)
New-Item -ItemType Directory -Force (Split-Path $Log) | Out-Null

if ($Node) { $env:Path = "$Node;" + $env:Path }
$env:OPENAI_API_KEY = $ApiKey
# Set or cleared on every run: the variables outlive the script in the calling
# session, and a vanilla launch must not inherit the previous modded one.
$fml = ""
if ($Modded -eq "1") { $fml = "fml3" }
Set-OrClear "ARENA_MODCOMPAT" $fml
Set-OrClear "ARENA_MODCOMPAT_LOG" $(if ($fml) { "1" } else { "" })
Set-OrClear "ARENA_MODS_DIR" $Mods
Set-OrClear "ARENA_REGISTRY_FILE" $Pack
# Quoted, so a path with spaces stays one option; with forward slashes, because
# inside the quotes Node reads a backslash as an escape character.
$env:NODE_OPTIONS = '--require="' + $preload.Replace('\', '/') + '"'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$init = "You have joined a Minecraft world as a teammate of the human players. Say a short hello."
if ($InitFile) { $init = (Get-Content -LiteralPath $InitFile -Raw -Encoding UTF8).Trim() }
# Defaults, then the settings file, then what the parameters say: a parameter
# always wins, so the file cannot quietly switch on -Insecure.
$settings = @{ load_memory = $true; allow_vision = $false; render_bot_view = $false }
if ($SettingsFile) {
    $extra = Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($entry in $extra.PSObject.Properties) { $settings[$entry.Name] = $entry.Value }
}
$settings.profiles = @($BotProfile)
$settings.port = [int]$Port
$settings.minecraft_version = $Version
$settings.init_message = $init
$settings.allow_insecure_coding = ($Insecure -eq "1")
$env:SETTINGS_JSON = ($settings | ConvertTo-Json -Compress)
Set-Location -LiteralPath $Mindcraft
"start $(Get-Date -Format HH:mm:ss) port=$Port version=$Version" | Out-File -Encoding utf8 -LiteralPath $Log
# node writes its diagnostics to stderr; they belong in the log, not in an
# exception, and as plain lines: PowerShell would otherwise print each first
# stderr line as an error record ("NativeCommandError", script position).
$ErrorActionPreference = "Continue"
& node main.js 2>&1 | ForEach-Object { "$_" } | Out-File -Append -Encoding utf8 -LiteralPath $Log
"exit $LASTEXITCODE" | Out-File -Append -Encoding utf8 -LiteralPath $Log
exit $LASTEXITCODE
