#!/usr/bin/env bash
# Archives the iOS Safari app around the built extension in apps/userscript/dist/extension, signs it
# for the App Store, and uploads it to App Store Connect, where it lands in TestFlight.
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

xcodebuild archive \
  -project apps/safari/Caelestis/Caelestis.xcodeproj \
  -scheme 'Caelestis (iOS)' \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$work/Caelestis.xcarchive" \
  MARKETING_VERSION="$version" \
  CURRENT_PROJECT_VERSION="$build" \
  "${signing[@]}"

xcodebuild -exportArchive \
  -archivePath "$work/Caelestis.xcarchive" \
  -exportOptionsPlist apps/safari/ExportOptions.plist \
  -exportPath "$work/export" \
  "${signing[@]}"

xcrun altool --upload-package "$work/export/Caelestis.ipa" \
  --type ios \
  --apple-id "$APP_STORE_APP_ID" \
  --bundle-id cx.mia.caelestis \
  --bundle-version "$build" \
  --bundle-short-version-string "$version" \
  --apiKey "$APP_STORE_CONNECT_KEY_ID" \
  --apiIssuer "$APP_STORE_CONNECT_ISSUER_ID"
