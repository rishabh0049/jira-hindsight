#!/usr/bin/env bash
# CycloneDX SBOM of the production dependency tree -> reports/sbom.json (gitignored).
# Usage: bash scripts/gen-sbom.sh   (or: npm run sbom)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p reports
npx cyclonedx-npm --omit dev --output-file reports/sbom.json
echo "SBOM written to reports/sbom.json"
