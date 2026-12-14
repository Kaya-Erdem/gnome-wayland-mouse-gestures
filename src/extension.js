import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Clutter button constants mapped via Mutter's meta_clutter_button_to_evdev:
// 3 -> BTN_RIGHT (0x111), 8 -> BTN_SIDE / Back (0x113), 9 -> BTN_EXTRA / Forward (0x114)
const BUTTON_RIGHT = Clutter.BUTTON_SECONDARY ?? 3;
const BUTTON_BACK = 8;
const BUTTON_FORWARD = 9;

// Pixel thresholds
const CLICK_MAX_MOVEMENT_PX = 16;
const GESTURE_TRIGGER_DX_PX = 42;
const HORIZONTAL_RATIO = 1.25;

// Only activate in Web Browsers and File Managers (leaves CAD/3D apps like FreeCAD & LibreCAD untouched)
const ALLOWED_WM_CLASS_REGEX =
    /^(brave|brave-browser|firefox|firefox-esr|librewolf|zen|floorp|chromium|chromium-browser|google-chrome|microsoft-edge|vivaldi|opera|epiphany|org\.gnome\.nautilus|nautilus|nemo|thunar|dolphin)/i;

export default class WaylandMouseGesturesExtension extends Extension {
    enable() {
        this._virtualPointer = null;
        this._passthroughPressCount = 0;
        this._passthroughReleaseCount = 0;
        this._pendingTimers = new Set();

        this._resetDragState();
        this._createHud();

        this._capturedEventId = global.stage.connect(
            'captured-event',
            this._onCapturedEvent.bind(this)
        );
    }

    disable() {
        if (this._capturedEventId) {
            global.stage.disconnect(this._capturedEventId);
            this._capturedEventId = 0;
        }

        for (const timerId of this._pendingTimers)
            GLib.Source.remove(timerId);
        this._pendingTimers.clear();

        this._destroyHud();
        this._resetDragState();
        this._virtualPointer = null;
        this._passthroughPressCount = 0;
        this._passthroughReleaseCount = 0;
    }

    _resetDragState() {
        this._tracking = false;
        this._startX = 0;
        this._startY = 0;
        this._lastX = 0;
        this._lastY = 0;
        this._maxDist = 0;
        this._direction = null; // 'back' | 'forward' | 'cancel' | null
    }

    _createHud() {
        this._hud = new St.Label({
            style_class: 'mouse-gesture-hud',
            text: '',
            visible: false,
            reactive: false,
        });
        Main.uiGroup.add_child(this._hud);
    }

    _destroyHud() {
        if (this._hud) {
            this._hud.destroy();
            this._hud = null;
        }
    }

    _updateHud(x, y, direction) {
        if (!this._hud)
            return;

        if (!direction) {
            this._hud.hide();
            return;
        }

        if (direction === 'back') {
            this._hud.set_text('← Geri');
            this._hud.remove_style_class_name('mouse-gesture-hud-cancel');
        } else if (direction === 'forward') {
            this._hud.set_text('İleri →');
            this._hud.remove_style_class_name('mouse-gesture-hud-cancel');
        } else {
            this._hud.set_text('× İptal');
            this._hud.add_style_class_name('mouse-gesture-hud-cancel');
        }

        this._hud.show();
        const [, natWidth] = this._hud.get_preferred_width(-1);
        const [, natHeight] = this._hud.get_preferred_height(-1);
        this._hud.set_position(
            Math.round(x - natWidth / 2),
            Math.round(Math.max(12, y - natHeight - 22))
        );
    }

    _ensureVirtualPointer() {
        if (this._virtualPointer)
            return this._virtualPointer;

        try {
            const backend = global.stage.get_context().get_backend();
            const seat = backend.get_default_seat();
            this._virtualPointer = seat.create_virtual_device(
                Clutter.InputDeviceType.POINTER_DEVICE
            );
        } catch (e) {
            console.error('[mouse-gestures] Failed to create virtual pointer:', e);
            this._virtualPointer = null;
        }
        return this._virtualPointer;
    }

    _emitVirtualButtonClick(button, isPassthroughRightClick = false) {
        const vptr = this._ensureVirtualPointer();
        if (!vptr)
            return;

        if (isPassthroughRightClick) {
            this._passthroughPressCount++;
            this._passthroughReleaseCount++;
        }

        const nowUs = GLib.get_monotonic_time();
        vptr.notify_button(nowUs, button, Clutter.ButtonState.PRESSED);

        const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 14, () => {
            this._pendingTimers.delete(timerId);
            if (this._virtualPointer) {
                this._virtualPointer.notify_button(
                    GLib.get_monotonic_time(),
                    button,
                    Clutter.ButtonState.RELEASED
                );
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(timerId);
    }

    _isTargetWindowAtPoint(x, y) {
        if (Main.overview.visible)
            return false;

        const focusWin = global.display.focus_window;
        if (!focusWin)
            return false;

        const wmClass = focusWin.get_wm_class?.() ?? '';
        const wmInstance = focusWin.get_wm_class_instance?.() ?? '';
        if (!ALLOWED_WM_CLASS_REGEX.test(wmClass) && !ALLOWED_WM_CLASS_REGEX.test(wmInstance))
            return false;

        // Ignore clicks outside the focused window (e.g. Ubuntu Dock or Top Bar)
        const rect = focusWin.get_frame_rect();
        if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height)
            return false;

        return true;
    }

    _computeDirection(dx, dy, maxDist) {
        if (maxDist < CLICK_MAX_MOVEMENT_PX)
            return null;

        if (Math.abs(dx) >= GESTURE_TRIGGER_DX_PX && Math.abs(dx) >= Math.abs(dy) * HORIZONTAL_RATIO)
            return dx < 0 ? 'back' : 'forward';

        return 'cancel';
    }

    _onCapturedEvent(_actor, event) {
        const type = event.type();

        if (type === Clutter.EventType.BUTTON_PRESS) {
            const btn = event.get_button();

            if (btn === BUTTON_RIGHT) {
                if (this._passthroughPressCount > 0) {
                    this._passthroughPressCount--;
                    return Clutter.EVENT_PROPAGATE;
                }

                const [x, y] = event.get_coords();
                if (!this._isTargetWindowAtPoint(x, y))
                    return Clutter.EVENT_PROPAGATE;

                this._tracking = true;
                this._startX = x;
                this._startY = y;
                this._lastX = x;
                this._lastY = y;
                this._maxDist = 0;
                this._direction = null;
                return Clutter.EVENT_STOP;
            }

            // If user chords another mouse button while holding right-click, abort gesture cleanly
            if (this._tracking) {
                this._updateHud(0, 0, null);
                this._resetDragState();
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.MOTION) {
            if (!this._tracking)
                return Clutter.EVENT_PROPAGATE;

            const [x, y] = event.get_coords();
            this._lastX = x;
            this._lastY = y;
            const dx = x - this._startX;
            const dy = y - this._startY;
            const dist = Math.hypot(dx, dy);
            if (dist > this._maxDist)
                this._maxDist = dist;

            const dir = this._computeDirection(dx, dy, this._maxDist);
            this._direction = dir;
            this._updateHud(x, y, dir);
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.BUTTON_RELEASE) {
            const btn = event.get_button();
            if (btn !== BUTTON_RIGHT)
                return Clutter.EVENT_PROPAGATE;

            if (this._passthroughReleaseCount > 0) {
                this._passthroughReleaseCount--;
                return Clutter.EVENT_PROPAGATE;
            }

            if (!this._tracking)
                return Clutter.EVENT_PROPAGATE;

            const [x, y] = event.get_coords();
            const dx = x - this._startX;
            const dy = y - this._startY;
            const dist = Math.hypot(dx, dy);
            if (dist > this._maxDist)
                this._maxDist = dist;

            const finalDir = this._computeDirection(dx, dy, this._maxDist);
            const wasStationaryClick = this._maxDist < CLICK_MAX_MOVEMENT_PX;

            this._updateHud(0, 0, null);
            this._resetDragState();

            if (wasStationaryClick)
                this._emitVirtualButtonClick(BUTTON_RIGHT, true);
            else if (finalDir === 'back')
                this._emitVirtualButtonClick(BUTTON_BACK, false);
            else if (finalDir === 'forward')
                this._emitVirtualButtonClick(BUTTON_FORWARD, false);

            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }
}
