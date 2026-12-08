#!/usr/bin/env bash
# Builds the bundle you hand to a company: the app, the installer and the docs, nothing else
# (no tests, demo, test bench or git history). Output: dist/kokal-crm-<version>.zip
#   npm run package
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./package.json').version")"
OUT="dist/kokal-crm-$VERSION.zip"
mkdir -p dist
git diff --quiet HEAD -- src public deploy || echo "Note: uncommitted changes are not included (it packs the last commit)."
git archive --format=zip --prefix="kokal-crm/" -o "$OUT" HEAD \
  src public deploy install.sh get.sh ai-install.sh .claude .github .cursor Dockerfile .dockerignore package.json package-lock.json README.md DEPLOY.md INSTALL.md AGENTS.md CLAUDE.md
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
echo "The company unzips it on their server and runs:  cd kokal-crm && sudo bash install.sh"
