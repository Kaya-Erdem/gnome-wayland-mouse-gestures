# GNOME Wayland Right-Click Mouse Gestures

Lightweight, zero-dependency **GNOME Shell (46–50) Wayland** extension that brings fast right-click mouse gestures to web browsers and file managers — without breaking right-click panning/orbiting in CAD or 3D tools.

## Features / Özellikler

- **Right-Click + Drag Left (`← Geri`)**: Navigate **Back** (emits native Mouse Back button `BTN_SIDE`).
- **Right-Click + Drag Right (`İleri →`)**: Navigate **Forward** (emits native Mouse Forward button `BTN_EXTRA`).
- **Stationary Right-Click**: Opens the standard context menu cleanly on button release (prevents Linux browsers from prematurely popping open context menus on `mousedown` while dragging).
- **Floating On-Screen HUD**: Displays a minimal `← Geri` / `İleri →` / `× İptal` pill indicator above the cursor during gestures.
- **CAD & 3D Safe (Smart App Allowlist)**: Only intercepts right-click inside supported browsers (`Brave`, `Firefox`, `Chrome`, `Chromium`, `Edge`, `Vivaldi`, `Opera`, `Zen`, `LibreWolf`, `Epiphany`) and file managers (`GNOME Files / Nautilus`, `Nemo`, `Thunar`, `Dolphin`). Engineering apps like **FreeCAD**, **LibreCAD**, **Blender**, and **VirtualBox** keep 100% raw right-click behavior.

---

## Installation / Kurulum

```bash
git clone https://github.com/Kaya-Erdem/gnome-wayland-mouse-gestures.git
cd gnome-wayland-mouse-gestures
chmod +x install.sh
./install.sh
```

> **Wayland Note / Not:** On GNOME Wayland, when installing a brand-new extension for the first time, log out of your Ubuntu/GNOME session once and log back in so GNOME Shell loads the new extension.

### Uninstall / Kaldırma

```bash
gnome-extensions uninstall mouse-gestures@erdemkaya.github.io
```

## License

MIT License
