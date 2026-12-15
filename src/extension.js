import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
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

// Match Web Browsers and File Managers across native, Snap, and Flatpak IDs
// (e.g. "brave-browser", "com.brave.Browser", "org.mozilla.firefox", "firefox_firefox", "org.gnome.Nautilus")
// while leaving CAD/3D/VM apps (FreeCAD, LibreCAD, Blender, VirtualBox) completely untouched.
const ALLOWED_APP_TOKEN_REGEX =
    /(?:^|[._/-])(brave|brave-browser|firefox|firefox-esr|librewolf|zen|floorp|chromium|chromium-browser|google-chrome|chrome|microsoft-edge|msedge|vivaldi|opera|epiphany|nautilus|nemo|thunar|dolphin)(?:$|[._/-])/i;

export default class WaylandMouseGesturesExtension extends Extension {
    enable() {
        this._virtualPointer = null;
        this._passthroughPressCount = 0;
        this._passthroughReleaseCount = 0;
        this._pendingTimers = new Set();
        this._eventFilterId = 0;
        this._capturedEventId = 0;

        this._resetDragState();
        this._createHud();

        // On GNOME 48-50 (Mutter 16-18), MetaWaylandEventHandler holds an input-only
        // ClutterGrab over Wayland surfaces, bypassing global.stage 'captured-event'.
        // Clutter.event_add_filter runs inside _clutter_event_process_filters before
        // stage event queueing and Wayland seat grabs, intercepting Wayland surfaces reliably.
        if (typeof Clutter.event_add_filter === 'function') {
            this._eventFilterId = Clutter.event_add_filter(
                null,
                this._onEventFilter.bind(this)
            );
        } else {
            this._capturedEventId = global.stage.connect(
                'captured-event',
                (_actor, event) => this._onEventFilter(event, null)
            );
        }
    }

    disable() {
        if (this._eventFilterId) {
            Clutter.event_remove_filter(this._eventFilterId);
            this._eventFilterId = 0;
        }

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
        this._targetWindow = null;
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
        // Dispatch on next main-loop tick so clutter_stage_handle_event finishes
        // unwinding the physical BUTTON_RELEASE before the virtual press arrives.
        const pressTimerId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._pendingTimers.delete(pressTimerId);

            const vptr = this._ensureVirtualPointer();
            if (!vptr)
                return GLib.SOURCE_REMOVE;

            if (isPassthroughRightClick)
                this._passthroughPressCount++;

            vptr.notify_button(
                Clutter.CURRENT_TIME,
                button,
                Clutter.ButtonState.PRESSED
            );

            const releaseTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 14, () => {
                this._pendingTimers.delete(releaseTimerId);
                if (this._virtualPointer) {
                    if (isPassthroughRightClick)
                        this._passthroughReleaseCount++;

                    this._virtualPointer.notify_button(
                        Clutter.CURRENT_TIME,
                        button,
                        Clutter.ButtonState.RELEASED
                    );
                }
                return GLib.SOURCE_REMOVE;
            });
            this._pendingTimers.add(releaseTimerId);

            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(pressTimerId);
    }

    _isShellChromeActor(actor) {
        if (!actor || actor === global.stage || actor === this._hud)
            return false;

        let cur = actor;
        while (cur) {
            if (
                cur instanceof Meta.WindowActor ||
                cur === global.window_group ||
                cur === global.top_window_group
            )
                return false;

            // Main.uiGroup adopts window_group; reaching uiGroup without hitting
            // window_group/WindowActor means the pointer is over Shell chrome (Top Bar, Dock, popup).
            if (cur === Main.uiGroup)
                return true;

            cur = cur.get_parent?.() ?? null;
        }
        return false;
    }

    _isAllowedWindow(win) {
        const candidates = [
            win.get_wm_class?.(),
            win.get_wm_class_instance?.(),
            win.get_gtk_application_id?.(),
            win.get_sandboxed_app_id?.(),
        ];
        return candidates.some(
            id => typeof id === 'string' && id.length > 0 && ALLOWED_APP_TOKEN_REGEX.test(id)
        );
    }

    _getTopWindowAtPoint(x, y) {
        const actors = global.get_window_actors();
        for (let i = actors.length - 1; i >= 0; i--) {
            const actor = actors[i];
            if (!actor || !actor.visible || actor.is_destroyed?.())
                continue;

            const win = actor.get_meta_window?.();
            if (!win || win.minimized)
                continue;

            const wtype = win.get_window_type();
            if (
                wtype === Meta.WindowType.DESKTOP ||
                wtype === Meta.WindowType.DOCK ||
                wtype === Meta.WindowType.TOOLTIP ||
                wtype === Meta.WindowType.NOTIFICATION ||
                wtype === Meta.WindowType.DND
            )
                continue;

            const rect = win.get_frame_rect();
            if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height)
                continue;

            return win;
        }
        return null;
    }

    _getTargetWindowAtPoint(x, y, eventActor) {
        if (Main.overview?.visible || (Main.modalCount ?? 0) > 0)
            return null;

        if (this._isShellChromeActor(eventActor))
            return null;

        const panelBox = Main.layoutManager?.panelBox;
        if (
            panelBox?.visible &&
            x >= panelBox.x &&
            x < panelBox.x + panelBox.width &&
            y >= panelBox.y &&
            y < panelBox.y + panelBox.height
        )
            return null;

        const topWin = this._getTopWindowAtPoint(x, y);
        if (!topWin || topWin.get_window_type() !== Meta.WindowType.NORMAL)
            return null;

        return this._isAllowedWindow(topWin) ? topWin : null;
    }

    _computeDirection(dx, dy, maxDist) {
        if (maxDist < CLICK_MAX_MOVEMENT_PX)
            return null;

        if (Math.abs(dx) >= GESTURE_TRIGGER_DX_PX && Math.abs(dx) >= Math.abs(dy) * HORIZONTAL_RATIO)
            return dx < 0 ? 'back' : 'forward';

        return 'cancel';
    }

    _onEventFilter(event, eventActor) {
        try {
            const type = event.type();

            if (type === Clutter.EventType.BUTTON_PRESS) {
                const btn = event.get_button();

                if (btn === BUTTON_RIGHT) {
                    if (this._passthroughPressCount > 0) {
                        this._passthroughPressCount--;
                        return Clutter.EVENT_PROPAGATE;
                    }

                    const [x, y] = event.get_coords();
                    const targetWin = this._getTargetWindowAtPoint(x, y, eventActor);
                    if (!targetWin)
                        return Clutter.EVENT_PROPAGATE;

                    this._tracking = true;
                    this._targetWindow = targetWin;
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
                const startWin = this._targetWindow;

                this._updateHud(0, 0, null);
                this._resetDragState();

                if (wasStationaryClick) {
                    this._emitVirtualButtonClick(BUTTON_RIGHT, true);
                } else if (finalDir === 'back' || finalDir === 'forward') {
                    // Ensure drag release did not land onto a completely different window
                    const releaseWin = this._getTopWindowAtPoint(x, y);
                    if (!releaseWin || releaseWin === startWin) {
                        this._emitVirtualButtonClick(
                            finalDir === 'back' ? BUTTON_BACK : BUTTON_FORWARD,
                            false
                        );
                    }
                }

                return Clutter.EVENT_STOP;
            }
        } catch (e) {
            console.error('[mouse-gestures] Event filter error:', e);
            this._updateHud(0, 0, null);
            this._resetDragState();
        }

        return Clutter.EVENT_PROPAGATE;
    }
}
