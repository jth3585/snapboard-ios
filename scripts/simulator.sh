#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
xcodebuild -version
xcodebuild -project ios/App/App.xcodeproj -scheme App \
  -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$PWD/DerivedData" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
  ONLY_ACTIVE_ARCH=YES ARCHS="$(uname -m)" build
app="$PWD/DerivedData/Build/Products/Release-iphonesimulator/App.app"
test -x "$app/App"
test -r "$app/public/index.html"
test -r "$app/PrivacyInfo.xcprivacy"
plutil -lint "$app/Info.plist" "$app/PrivacyInfo.xcprivacy"
echo 'iOS simulator build verified'
