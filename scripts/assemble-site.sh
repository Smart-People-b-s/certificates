#!/usr/bin/env bash
# Assembles the deployable site into ./_site (used by the Pages workflow and by local tests).
# Only these folders are published; docs/, supabase/ and dev/ never leave the repository.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf _site && mkdir -p _site/src _site/assets
cp -r site/. _site/
cp -r src/. _site/src/
cp -r assets/fonts _site/assets/fonts
cp _site/index.html _site/404.html      # GitHub Pages serves 404.html for unknown paths: the same app resolves /<ID>
echo "assembled _site"
