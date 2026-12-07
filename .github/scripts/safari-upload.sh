#!/usr/bin/env bash
# Archives the iOS and macOS Safari apps around the built extension in apps/userscript/dist/extension,
# signs them for the App Store, and uploads them to App Store Connect, where they land in TestFlight.
#
# Usage: safari-upload.sh <build-number>
#
# The build number must rise with every upload of the same version. The App Store Connect API key
# signs and uploads, so the runner needs no certificates: APP_STORE_CONNECT_KEY holds the .p8
# contents, with APP_STORE_CONNECT_KEY_ID and APP_STORE_CONNECT_ISSUER_ID beside it.
set -euo pipefail

build="${1:?usage: safari-upload.sh <build-number>}"
: "${APP_STORE_CONNECT_KEY:?}" "${APP_STORE_CONNECT_KEY_ID:?}" "${APP_STORE_CONNECT_ISSUER_ID:?}"

# App Store Connect's ID for the Caelestis app record.
APP_STORE_APP_ID=6842353825
version="$(node -p 'require("./apps/userscript/dist/extension/manifest.json").version')"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# altool finds the key by its ID in API_PRIVATE_KEYS_DIR; xcodebuild takes the path.
export API_PRIVATE_KEYS_DIR="$work/keys"
mkdir -m 700 "$API_PRIVATE_KEYS_DIR"
key="$API_PRIVATE_KEYS_DIR/AuthKey_$APP_STORE_CONNECT_KEY_ID.p8"
printf '%s\n' "$APP_STORE_CONNECT_KEY" > "$key"

signing=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$key"
  -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID"
  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
)

# usage: upload <platform> <App Store Connect platform> <altool type> <exported package>
upload() {
  local platform="$1" store_platform="$2" type="$3" package="$4"

  # A rerun after the other platform failed finds this build already uploaded, and moves on.
  if node .github/scripts/app-store-connect.mjs uploaded "$store_platform" "$version" "$build"; then
    echo "App Store Connect already has $platform $version ($build)."
    return
  fi

  xcodebuild archive \
    -project apps/safari/Caelestis/Caelestis.xcodeproj \
    -scheme "Caelestis ($platform)" \
    -configuration Release \
    -destination "generic/platform=$platform" \
    -archivePath "$work/$type.xcarchive" \
    MARKETING_VERSION="$version" \
    CURRENT_PROJECT_VERSION="$build" \
    "${signing[@]}"

  xcodebuild -exportArchive \
    -archivePath "$work/$type.xcarchive" \
    -exportOptionsPlist apps/safari/ExportOptions.plist \
    -exportPath "$work/$type" \
    "${signing[@]}"

  xcrun altool --upload-package "$work/$type/$package" \
    --type "$type" \
    --apple-id "$APP_STORE_APP_ID" \
    --bundle-id cx.mia.caelestis \
    --bundle-version "$build" \
    --bundle-short-version-string "$version" \
    --apiKey "$APP_STORE_CONNECT_KEY_ID" \
    --apiIssuer "$APP_STORE_CONNECT_ISSUER_ID"
}

upload iOS IOS ios Caelestis.ipa
upload macOS MAC_OS macos Caelestis.pkg
