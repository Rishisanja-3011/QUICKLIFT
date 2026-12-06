param(
    [Parameter(Mandatory)] [string] $Address,
    [ValidateRange(1, 65535)] [int] $Port = 5443,
    [switch] $Install
)

$ErrorActionPreference = 'Stop'
$environmentNames = @('QUICKLIFT_LAN_CA', 'EXPO_PUBLIC_API_URL', 'ANDROID_HOME', 'JAVA_HOME', 'EXPO_OFFLINE', 'CI')
$previousEnvironment = @{}
foreach ($name in $environmentNames) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

Push-Location -LiteralPath $PSScriptRoot
try {
    $certificate = python -B .\lan_trial.py prepare $Address
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the Wi-Fi trial certificate.' }
    $env:QUICKLIFT_LAN_CA = $certificate
    $env:EXPO_PUBLIC_API_URL = "https://$($Address):$Port"
    $env:EXPO_OFFLINE = '1'
    $env:CI = '1'
    foreach ($name in @('JAVA_HOME', 'ANDROID_HOME')) {
        $configured = [Environment]::GetEnvironmentVariable($name, 'User')
        if ($configured) { [Environment]::SetEnvironmentVariable($name, $configured, 'Process') }
    }

    npx.cmd --no-install expo prebuild --platform android --no-install --no-clean
    if ($LASTEXITCODE -ne 0) { throw 'Expo could not configure the Android project.' }

    & .\android\gradlew.bat --project-dir android :app:assembleWifiTrial '-PreactNativeArchitectures=arm64-v8a' --console=plain
    if ($LASTEXITCODE -ne 0) { throw 'The QuickLift APK build failed.' }

    $apk = (Resolve-Path -LiteralPath '.\android\app\build\outputs\apk\wifiTrial\app-wifiTrial.apk').Path
    if ($Install) {
        $adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
        & $adb install -r $apk
        if ($LASTEXITCODE -ne 0) { throw 'ADB could not update QuickLift on the connected phone.' }
    }
    Write-Output $apk
} finally {
    Pop-Location
    foreach ($name in $environmentNames) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
}
