#!/usr/bin/env bash
set -euo pipefail
app="${1:-}"
case "$app" in food|ship) ;; *) echo "usage: $0 <food|ship>" >&2; exit 2 ;; esac
for v in IOS_ASC_KEY_P8_BASE64 IOS_ASC_KEY_ID IOS_ASC_ISSUER_ID IOS_TEAM_ID APP_VERSION_NAME APP_VERSION_CODE API_BASE_URL APP_ID SOURCE_SHA DEVICE_ENVIRONMENT RUNNER_TEMP IOS_UPLOAD; do
  [ -n "${!v:-}" ] || { echo "missing: $v" >&2; exit 1; }
done
printf '%s' "$IOS_ASC_KEY_ID" | grep -Eq '^[A-Z0-9]{10}$' || { echo "IOS_ASC_KEY_ID must be 10 letters/digits" >&2; exit 1; }
printf '%s' "$IOS_ASC_ISSUER_ID" | grep -Eq '^[0-9a-fA-F-]{36}$' || { echo "IOS_ASC_ISSUER_ID must be a UUID" >&2; exit 1; }
printf '%s' "$IOS_TEAM_ID" | grep -Eq '^[A-Z0-9]{10}$' || { echo "IOS_TEAM_ID must be 10 letters/digits" >&2; exit 1; }
case "$IOS_UPLOAD" in true|false) ;; *) echo "IOS_UPLOAD must be true or false" >&2; exit 1 ;; esac

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work="$RUNNER_TEMP/ios-release"
key="$work/AuthKey_${IOS_ASC_KEY_ID}.p8"
rm -rf "$work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
umask 077
printf '%s' "$IOS_ASC_KEY_P8_BASE64" | base64 --decode > "$key"
grep -q 'BEGIN PRIVATE KEY' "$key" || { echo "the API key is not a valid .p8" >&2; exit 1; }
auth=(-allowProvisioningUpdates -authenticationKeyPath "$key" -authenticationKeyID "$IOS_ASC_KEY_ID" -authenticationKeyIssuerID "$IOS_ASC_ISSUER_ID")

require_aps_production() {
  local bundle="$1" label="$2" entitlements value
  [ -d "$bundle" ] || { echo "::error title=entitlements::$label: the app bundle was not found" >&2; exit 1; }
  entitlements="$work/entitlements.plist"
  codesign -d --entitlements :- "$bundle" > "$entitlements" 2>/dev/null || { echo "::error title=entitlements::$label: the app is not signed, so it carries no entitlements" >&2; exit 1; }
  value="$(plutil -extract aps-environment raw -o - "$entitlements" 2>/dev/null || true)"
  if [ "$value" != "production" ]; then
    echo "::error title=entitlements::$label: aps-environment is '${value:-missing}', expected production; nothing was uploaded" >&2
    exit 1
  fi
  echo "$label: aps-environment=production"
}

write_export_options() {
  local destination="$1" symbols="$2"
  cat > "$work/ExportOptions-$destination.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$destination</string>
  <key>teamID</key><string>$IOS_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><$symbols/>
</dict></plist>
PLIST
}

cd "$root/mobile/$app"
flutter build ios --release --no-codesign \
  --build-name="$APP_VERSION_NAME" --build-number="$APP_VERSION_CODE" \
  --dart-define=M14_OFFLINE_MAP=true \
  --dart-define=API_BASE_URL="$API_BASE_URL" \
  --dart-define=APP_ID="$APP_ID" \
  --dart-define=APP_VERSION="$APP_VERSION_NAME" \
  --dart-define=BUILD_NUMBER="$APP_VERSION_CODE" \
  --dart-define=CI_RUN="${GITHUB_RUN_ID:-0}" \
  --dart-define=SOURCE_SHA="$SOURCE_SHA" \
  --dart-define=BUILT_AT="$(date -u +%Y-%m-%dT%H:%MZ)" \
  --dart-define=SIGNING_MODE="stable" \
  --dart-define=DEVICE_ENVIRONMENT="$DEVICE_ENVIRONMENT"

cd ios
xcodebuild -workspace Runner.xcworkspace -scheme Runner -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$work/Runner.xcarchive" \
  DEVELOPMENT_TEAM="$IOS_TEAM_ID" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
  archive
entitlements_file="$PWD/Runner/Runner.entitlements"
[ -f "$entitlements_file" ] || { echo "missing Runner/Runner.entitlements in the generated iOS project" >&2; exit 1; }
archived_app="$work/Runner.xcarchive/Products/Applications/Runner.app"
shopt -s nullglob
nested=("$archived_app"/Frameworks/*.framework "$archived_app"/Frameworks/*.dylib "$archived_app"/PlugIns/*.appex)
shopt -u nullglob
for item in ${nested[@]+"${nested[@]}"}; do
  codesign --force --sign - --timestamp=none "$item"
done
codesign --force --sign - --timestamp=none --generate-entitlement-der --entitlements "$entitlements_file" "$archived_app"
require_aps_production "$archived_app" "archive"

write_export_options export false
xcodebuild -exportArchive -archivePath "$work/Runner.xcarchive" -exportOptionsPlist "$work/ExportOptions-export.plist" \
  -exportPath "$work/export-check" "${auth[@]}"
shopt -s nullglob
ipas=("$work/export-check/"*.ipa)
shopt -u nullglob
[ "${#ipas[@]}" -eq 1 ] || { echo "expected exactly one exported .ipa, found ${#ipas[@]}" >&2; exit 1; }
unzip -q "${ipas[0]}" -d "$work/ipa"
shopt -s nullglob
bundles=("$work/ipa/Payload/"*.app)
shopt -u nullglob
[ "${#bundles[@]}" -eq 1 ] || { echo "expected exactly one app in the exported .ipa, found ${#bundles[@]}" >&2; exit 1; }
exported_id="$(plutil -extract CFBundleIdentifier raw -o - "${bundles[0]}/Info.plist")"
[ "$exported_id" = "$APP_ID" ] || { echo "the exported app is $exported_id, expected $APP_ID" >&2; exit 1; }
require_aps_production "${bundles[0]}" "exported ipa"

if [ "$IOS_UPLOAD" != "true" ]; then
  echo "Verified only (upload=false): $APP_ID $APP_VERSION_NAME ($APP_VERSION_CODE) has aps-environment=production; nothing was uploaded"
  exit 0
fi

write_export_options upload true
xcodebuild -exportArchive -archivePath "$work/Runner.xcarchive" -exportOptionsPlist "$work/ExportOptions-upload.plist" \
  -exportPath "$work/export-upload" "${auth[@]}"
echo "TestFlight upload finished for $APP_ID $APP_VERSION_NAME ($APP_VERSION_CODE)"
