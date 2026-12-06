#!/bin/bash
# Build, sign and (re)start the GeekSpoons helper.
#   helper/build.sh            build, install the LaunchAgent, start it
#   helper/build.sh --no-start build only
# Needs only the Xcode command line tools and no Apple ID. Signs with the
# local "GeekSpoons Local" certificate when there is one, otherwise ad-hoc.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SUPPORT="$HOME/Library/Application Support/GeekSpoons"
APP="$SUPPORT/GeekSpoonsHelper.app"
LABEL="com.geekspoons.helper"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/Library/Logs/GeekSpoons"

mkdir -p "$APP/Contents/MacOS" "$LOGS"
swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/geekspoons-helper" "$HERE"/*.swift
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
# Sign with the local certificate if it exists. A stable identity means macOS
# keeps the calendar permission across rebuilds; an ad-hoc signature changes
# every build, and the helper then waits silently behind a permission prompt.
SIGN_ID="GeekSpoons Local"
if security find-identity -v -p codesigning 2>/dev/null | grep -q "\"$SIGN_ID\""; then
    codesign --force --sign "$SIGN_ID" "$APP"
    echo "signed with $SIGN_ID"
else
    codesign --force --sign - "$APP"
    echo "WARNING: no \"$SIGN_ID\" certificate in the keychain; signed ad-hoc."
    echo "         macOS may ask for calendar access again. Watch the Mac's screen."
fi
echo "built $APP"
[ "${1:-}" = "--no-start" ] && exit 0

cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>$LABEL</string>
    <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/geekspoons-helper</string></array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>30</integer>
    <key>ProcessType</key><string>Background</string>
    <key>StandardErrorPath</key><string>$LOGS/helper.log</string>
    <key>StandardOutPath</key><string>$LOGS/helper.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENT"
echo "started $LABEL"
