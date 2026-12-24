#!/usr/bin/env bash
# Archives the iOS and macOS Safari apps around the built extension in apps/userscript/dist/extension,
# signs them for the App Store, and uploads them to App Store Connect, where they land in TestFlight.
#
# Usage: safari-upload.sh <build-number>
#
# The build number must rise with every upload of the same version. APP_STORE_CONNECT_KEY holds the
# App Store Connect API key's .p8 contents, with APP_STORE_CONNECT_KEY_ID and
# APP_STORE_CONNECT_ISSUER_ID beside it.
#
# The runner has no certificate and must not create one: its private key would be lost with the
# runner, and Apple caps how many an account holds. So the archive is signed ad hoc, which needs no
# certificate, and only the export signs for real, with the distribution certificate Apple keeps.
# Never pass -allowProvisioningUpdates to the archive: that is what creates a certificate.
set -euo pipefail

build="${1:?usage: safari-upload.sh <build-number>}"
: "${APP_STORE_CONNECT_KEY:?}" "${APP_STORE_CONNECT_KEY_ID:?}" "${APP_STORE_CONNECT_ISSUER_ID:?}"

# App Store Connect's ID for the Caelestis app record.
APP_STORE_APP_ID=6842353825
team="$(plutil -extract teamID raw apps/safari/ExportOptions.plist)"
version="$(node -p 'require("./apps/userscript/dist/extension/manifest.json").version')"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# altool finds the key by its ID in API_PRIVATE_KEYS_DIR; xcodebuild takes the path.
export API_PRIVATE_KEYS_DIR="$work/keys"
mkdir -m 700 "$API_PRIVATE_KEYS_DIR"
key="$API_PRIVATE_KEYS_DIR/AuthKey_$APP_STORE_CONNECT_KEY_ID.p8"
printf '%s\n' "$APP_STORE_CONNECT_KEY" > "$key"

export_signing=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$key"
  -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID"
  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
)

# usage: sign_ad_hoc <bundle> <entitlements file>
sign_ad_hoc() {
  codesign --force --sign - --entitlements "$2" "$1"
}

# Prints a signed bundle's entitlements as JSON, or {} when it has none.
# usage: entitlements <bundle>
entitlements() {
  codesign --display --entitlements - --xml "$1" | plutil -convert json -o - - || echo '{}'
}

# Fails unless the exported app and its extension are signed by our team and keep every entitlement
# they were archived with, so an app without its sandbox or App Group is never uploaded.
# usage: verify_export <archived app> <exported app>
verify_export() {
  local archived="$1" exported="$2" extension bundle declared signed
  extension="$(find "$archived" -name '*.appex')"
  : "${extension:?The archived app has no extension}"
  for bundle in "" "${extension#"$archived"}"; do
    codesign --verify --strict -R "=anchor apple generic and certificate leaf[subject.OU] = \"$team\"" \
      "$exported$bundle"
    declared="$(entitlements "$archived$bundle")"
    signed="$(entitlements "$exported$bundle")"
    echo "Caelestis.app$bundle: archived with $declared, exported with $signed"
    if ! jq -en --argjson declared "$declared" --argjson signed "$signed" \
      '$declared != {} and ($declared | to_entries | all(.value == $signed[.key]))' > /dev/null; then
      echo "::error::The export dropped an entitlement from Caelestis.app$bundle, so it was not uploaded."
      return 1
    fi
  done
}

# usage: upload <platform> <App Store Connect platform> <altool type> <exported package>
upload() {
  local platform="$1" store_platform="$2" type="$3" package="$4"
  local project=apps/safari/Caelestis contents="$work/$type-contents" app archive_signing

  # A rerun after the other platform failed finds this build already uploaded, and moves on.
  if node .github/scripts/app-store-connect.mjs uploaded "$store_platform" "$version" "$build"; then
    echo "App Store Connect already has $platform $version ($build)."
    return
  fi

  archive_signing=(CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=-)
  # Xcode refuses to sign an iOS app ad hoc, so that archive is built unsigned and signed below.
  if [ "$platform" = iOS ]; then archive_signing=(CODE_SIGNING_ALLOWED=NO); fi

  xcodebuild archive \
    -project "$project/Caelestis.xcodeproj" \
    -scheme "Caelestis ($platform)" \
    -configuration Release \
    -destination "generic/platform=$platform" \
    -archivePath "$work/$type.xcarchive" \
    MARKETING_VERSION="$version" \
    CURRENT_PROJECT_VERSION="$build" \
    "${archive_signing[@]}"

  app="$work/$type.xcarchive/Products/Applications/Caelestis.app"
  # The export reads the entitlements to ship from the archive's signatures.
  if [ "$platform" = iOS ]; then
    sign_ad_hoc "$app/PlugIns/Caelestis Extension.appex" "$project/iOS (Extension)/Caelestis Extension.entitlements"
    sign_ad_hoc "$app" "$project/iOS (App)/Caelestis.entitlements"
  fi

  xcodebuild -exportArchive \
    -archivePath "$work/$type.xcarchive" \
    -exportOptionsPlist apps/safari/ExportOptions.plist \
    -exportPath "$work/$type" \
    "${export_signing[@]}"

  case "$package" in
    *.ipa) ditto -x -k "$work/$type/$package" "$contents" ;;
    *.pkg) pkgutil --expand-full "$work/$type/$package" "$contents" ;;
  esac
  verify_export "$app" "$(find "$contents" -name Caelestis.app -type d)"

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
