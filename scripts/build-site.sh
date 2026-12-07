#!/bin/sh
# Builds the Cloudflare Pages upload folder dist/site (web app + capacitor runtime + APK + download page).
set -e
cd "$(dirname "$0")/.."
rm -rf dist/site && mkdir -p dist/site
cp -r index.html offline.html manifest.webmanifest sw.js css js icons fonts download dist/site/
cp node_modules/@capacitor/core/dist/capacitor.js dist/site/capacitor.js
# load the Capacitor runtime first: a no-op on the web, the native bridge inside the Android app
sed -i 's#<script type="module" src="js/app.js"></script>#<script src="capacitor.js"></script>\n<script type="module" src="js/app.js"></script>#' dist/site/index.html
grep -q 'capacitor.js' dist/site/index.html
[ -f dist/djski.apk ] && cp dist/djski.apk dist/site/djski.apk
cat > dist/site/_headers <<'H'
/djski.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="DJ.ski.apk"
  Cache-Control: no-cache

/sw.js
  Cache-Control: no-cache

/js/*
  Cache-Control: no-cache

/index.html
  Cache-Control: no-cache
H
echo "site ready: $(du -sh dist/site | cut -f1)"
