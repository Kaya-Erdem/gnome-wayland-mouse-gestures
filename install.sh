#!/usr/bin/env bash
set -euo pipefail

UUID="mouse-gestures@erdemkaya.github.io"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="${REPO_DIR}/src"
BUILD_DIR="${REPO_DIR}/dist"

mkdir -p "${BUILD_DIR}"

echo "[1/3] Packing GNOME Shell extension (${UUID})..."
gnome-extensions pack "${SRC_DIR}" \
    --force \
    --out-dir="${BUILD_DIR}"

ZIP_PATH="${BUILD_DIR}/${UUID}.shell-extension.zip"

echo "[2/3] Installing extension bundle..."
gnome-extensions install --force "${ZIP_PATH}"

echo "[3/3] Enabling extension..."
if gnome-extensions list | grep -qx "${UUID}"; then
    gnome-extensions enable "${UUID}"
    echo "SUCCESS: ${UUID} is enabled and active!"
else
    # Pre-add to enabled-extensions gsettings so it activates automatically on next GNOME Shell login
    CURRENT="$(gsettings get org.gnome.shell enabled-extensions)"
    if [[ "${CURRENT}" != *"${UUID}"* ]]; then
        if [[ "${CURRENT}" == "@as []" ]]; then
            gsettings set org.gnome.shell enabled-extensions "['${UUID}']"
        else
            NEW_LIST="${CURRENT%]*}, '${UUID}']"
            gsettings set org.gnome.shell enabled-extensions "${NEW_LIST}"
        fi
    fi
    echo "INSTALLED: Extension files are installed and queued in enabled-extensions."
    echo "NOTE: On Wayland, GNOME Shell discovers newly added extensions after logging out and logging back in once."
fi
