#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
app="$PWD/dist/asd3d Finder.app"
mkdir -p "$app/Contents/MacOS" .build/SwiftModules
cp platform/macos/Info.plist "$app/Contents/"
plutil -lint "$app/Contents/Info.plist"
xcrun swiftc -module-cache-path "$PWD/.build/SwiftModules" -O platform/macos/main.swift -o "$app/Contents/MacOS/asd3d-finder"
codesign --force --sign - "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
echo "Registered $app"
