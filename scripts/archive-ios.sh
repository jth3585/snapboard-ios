#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bundle="${IOS_BUNDLE_ID:-app.snapboard.mobile}"
build="${IOS_BUILD_NUMBER:-1}"
[[ "$bundle" =~ ^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$ ]]
[[ "$build" =~ ^[1-9][0-9]{0,8}$ ]]
output="$PWD/DerivedData/App.xcarchive"
xcodebuild -version
xcodebuild archive -project ios/App/App.xcodeproj -scheme App \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath "$PWD/DerivedData/device" -archivePath "$output" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY='' \
  PRODUCT_BUNDLE_IDENTIFIER="$bundle" CURRENT_PROJECT_VERSION="$build" \
  COMPILER_INDEX_STORE_ENABLE=NO
python3 scripts/verify-archive.py "$output" "$bundle" "$build"
