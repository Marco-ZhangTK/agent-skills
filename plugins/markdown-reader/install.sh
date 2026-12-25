#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/markdown-reader"

echo "Installing markdown-reader to ${TARGET_DIR} ..."
mkdir -p "${TARGET_DIR}"

cp -R "${SOURCE_DIR}/." "${TARGET_DIR}/"
rm -rf "${TARGET_DIR}/.git" "${TARGET_DIR}/node_modules" "${TARGET_DIR}/data"

cd "${TARGET_DIR}"
npm install --no-audit --no-fund
npm run build

echo "Done! Open Antigravity and enable Markdown Reader in Plugins."
