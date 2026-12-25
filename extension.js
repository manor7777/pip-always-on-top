/*
 * PiP Always on Top
 *
 * Finds Picture-in-Picture windows from any app, keeps them above other windows and on every
 * workspace, and moves each one to the bottom-right corner when it appears.
 *
 * Written to avoid the crashes of older PiP extensions:
 *  - windows are found through display::window-created, never through workspace signals, so
 *    sticking a window (which moves it between workspaces) cannot re-enter our own handlers;
 *  - every change to a window is made from an idle callback, never inside a Mutter signal;
 *  - each window's signals are disconnected exactly once, on 'unmanaging' or on disable;
 *  - a window that has gone away is never touched (all deferred work checks it is still tracked).
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

/* Whole-title matches (lower case). Firefox, Chrome/Brave/Chromium/Edge/Vivaldi/Opera and
 * translations of their PiP windows. Whole-title only, so a normal browser window whose tab is
 * called e.g. "Picture in picture explained" is not caught. */
const PIP_TITLES = new Set([
    'picture-in-picture',
    'picture in picture',
    'picture in picture.',
    'pip',
    'bild-im-bild',
    'bild im bild',
    'image dans l’image',
    'image dans l\'image',
    'incrustation vidéo',
    'imagen en imagen',
    'imagen dentro de imagen',
    'imagem em imagem',
    'imagem no ecrã',
    'immagine nell’immagine',
    'immagine nell\'immagine',
    'picture-in-picture-modus',
    'beeld-in-beeld',
    'obraz w obrazie',
    'obraz v obraze',
    'kép a képben',
    'bild-i-bild',
    'billede i billede',
    'kuva kuvassa',
    'картинка в картинке',
    'картинка в картинці',
    'resim içinde resim',
    '画中画',
    '子母畫面',
    'ピクチャー イン ピクチャー',
    'ピクチャーインピクチャー',
    '화면 속 화면',
    'telegramdesktop', // Telegram's floating video player
]);

const PIP_SUFFIXES = [' - pip', ' — pip', ' (pip)'];

/* Apps that turn their own main window into a small PiP player instead of opening a new one.
 * Matched against the Wayland app id / WM_CLASS. */
const SELF_PIP_APPS = new Set(['foyer']);

/* A self-PiP app's window counts as PiP while it is at most this share of the work area. */
const SELF_PIP_MAX_SHARE = 0.45;

/* Wait this long after a window becomes PiP before moving it, so the app's own resize and
 * Mutter's initial placement have finished. */
const MOVE_DELAY_MS = 150;

/* Pressing a PiP window's restore ("back to tab") button closes it and makes the browser ask for
 * its main window to be activated. GNOME refuses and only marks that window as demanding attention.
 * The close and minimise buttons don't ask, so a request from the same process this close to the
 * PiP window closing means "restore". In practice the gap is about 20 ms. */
const RESTORE_WINDOW_MS = 1000;

export default class PipAlwaysOnTop extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._windows = new Map(); // Meta.Window -> state

        this._createdId = global.display.connect('window-created',
            (_display, win) => this._track(win));

        this._raiseIdle = 0;
        this._clearIdle = 0;
        this._pipClosed = null; // {pid, time} of the last PiP window that closed
        this._attentionId = global.display.connect('window-demands-attention',
            (_display, win) => this._onAttention(win));

        this._settingsId = this._settings.connect('changed', () => {
            for (const win of this._windows.keys())
                this._queueCheck(win);
        });

        for (const actor of global.get_window_actors()) {
            const win = actor.get_meta_window?.() ?? actor.meta_window;
            if (win)
                this._track(win);
        }
    }

    disable() {
        global.display.disconnect(this._createdId);
        this._createdId = 0;
        global.display.disconnect(this._attentionId);
        this._attentionId = 0;
        if (this._raiseIdle) {
            GLib.source_remove(this._raiseIdle);
            this._raiseIdle = 0;
        }
        if (this._clearIdle) {
            GLib.source_remove(this._clearIdle);
            this._clearIdle = 0;
        }
        this._pipClosed = null;
        this._settings.disconnect(this._settingsId);
        this._settingsId = 0;

        for (const [win, state] of this._windows) {
            this._untrack(win, state);
            this._restore(win, state);
        }
        this._windows.clear();
        this._windows = null;
        this._settings = null;
    }

    _track(win) {
        if (this._windows.has(win))
            return;
        const type = win.get_window_type();
        if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK ||
            win.is_override_redirect())
            return;

        const state = {
            ids: [],
            idle: 0,
            moveTimer: 0,
            isPip: false,
            pid: 0,
            madeAbove: false,
            madeSticky: false,
        };
        const check = () => this._queueCheck(win);
        state.ids.push(win.connect('notify::title', check));
        state.ids.push(win.connect('notify::wm-class', check));
        state.ids.push(win.connect('size-changed', check));
        state.ids.push(win.connect('notify::fullscreen', check));
        state.ids.push(win.connect('unmanaging', () => {
            this._untrack(win, state);
            this._windows?.delete(win);
            if (state.isPip)
                this._onPipClosed(state.pid);
        }));
        this._windows.set(win, state);
        this._queueCheck(win);
    }

    _untrack(win, state) {
        for (const id of state.ids)
            win.disconnect(id);
        state.ids = [];
        if (state.idle) {
            GLib.source_remove(state.idle);
            state.idle = 0;
        }
        if (state.moveTimer) {
            GLib.source_remove(state.moveTimer);
            state.moveTimer = 0;
        }
    }

    _queueCheck(win) {
        const state = this._windows?.get(win);
        if (!state || state.idle)
            return;
        state.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            state.idle = 0;
            if (this._windows?.get(win) === state)
                this._check(win, state);
            return GLib.SOURCE_REMOVE;
        });
    }

    _appId(win) {
        return (win.get_gtk_application_id?.() || win.get_sandboxed_app_id?.() ||
            win.get_wm_class() || win.get_wm_class_instance?.() || '').toLowerCase();
    }

    _isMaximized(win) {
        if (typeof win.is_maximized === 'function')
            return win.is_maximized();
        return win.get_maximized() !== 0;
    }

    _detect(win) {
        const title = (win.get_title() || '').trim().toLowerCase();
        if (title) {
            if (PIP_TITLES.has(title))
                return true;
            if (PIP_SUFFIXES.some(s => title.endsWith(s)))
                return true;
            for (const extra of this._settings.get_strv('extra-titles')) {
                const e = extra.trim().toLowerCase();
                if (e && title.includes(e))
                    return true;
            }
        }

        // Apps like Foyer shrink their own window into a borderless mini player.
        const appId = this._appId(win);
        if ([...SELF_PIP_APPS].some(a => appId === a || appId.endsWith(`.${a}`))) {
            if (win.is_fullscreen() || this._isMaximized(win))
                return false;
            const rect = win.get_frame_rect();
            const area = win.get_work_area_current_monitor();
            if (rect.width <= 0 || area.width <= 0)
                return false;
            return rect.width <= area.width * SELF_PIP_MAX_SHARE &&
                rect.height <= area.height * SELF_PIP_MAX_SHARE;
        }
        return false;
    }

    _check(win, state) {
        const isPip = this._detect(win);

        if (isPip) {
            if (!win.is_above()) {
                win.make_above();
                state.madeAbove = true;
            }
            const stick = this._settings.get_boolean('stick');
            if (stick && !win.is_on_all_workspaces()) {
                win.stick();
                state.madeSticky = true;
            } else if (!stick && state.madeSticky) {
                win.unstick();
                state.madeSticky = false;
            }
            if (!state.isPip && this._settings.get_boolean('move-to-corner'))
                this._queueMove(win, state);
        } else if (state.isPip) {
            if (state.moveTimer) {
                GLib.source_remove(state.moveTimer);
                state.moveTimer = 0;
            }
            this._restore(win, state);
        }
        state.isPip = isPip;
        if (isPip && !state.pid) {
            state.pid = win.get_pid();
            this._clearPending(state.pid);
        }
    }

    _onPipClosed(pid) {
        if (pid <= 0)
            return;
        this._pipClosed = {pid, time: GLib.get_monotonic_time()};
    }

    /* Mutter only signals a window's first request for attention. While a PiP window is open, clear
     * any request its browser already has pending, so that the one made by restoring is noticed. */
    _clearPending(pid) {
        for (const [win, state] of this._windows) {
            if (!state.isPip && win.demands_attention && win.get_pid() === pid)
                win.unset_demands_attention();
        }
    }

    _onAttention(win) {
        const state = this._windows?.get(win);
        if (!state || state.isPip)
            return;
        const pid = win.get_pid();
        const closed = this._pipClosed;
        if (!closed || closed.pid !== pid ||
            GLib.get_monotonic_time() - closed.time > RESTORE_WINDOW_MS * 1000) {
            // Not a restore. If this app has a PiP window open, don't let the request linger.
            if ([...this._windows.values()].some(st => st.isPip && st.pid === pid) && !this._clearIdle) {
                this._clearIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._clearIdle = 0;
                    this._clearPending(pid);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        this._pipClosed = null;
        if (!this._settings.get_boolean('raise-on-restore'))
            return;

        if (this._raiseIdle)
            GLib.source_remove(this._raiseIdle);
        this._raiseIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._raiseIdle = 0;
            // Also unminimises it and switches to its workspace if needed.
            if (this._windows?.has(win))
                Main.activateWindow(win);
            return GLib.SOURCE_REMOVE;
        });
    }

    _restore(win, state) {
        if (state.madeAbove && win.is_above())
            win.unmake_above();
        if (state.madeSticky && win.is_on_all_workspaces())
            win.unstick();
        state.madeAbove = false;
        state.madeSticky = false;
    }

    /* Moves the window to the corner once it is on screen. A brand-new window is placed by Mutter
     * when it first maps, which would undo an earlier move, so wait until it is visible, move it,
     * and check again shortly after in case the app or Mutter moved it back. */
    _queueMove(win, state) {
        if (state.moveTimer)
            GLib.source_remove(state.moveTimer);
        let tries = 0;
        let moved = 0;
        state.moveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MOVE_DELAY_MS, () => {
            if (this._windows?.get(win) !== state || !state.isPip ||
                win.is_fullscreen() || this._isMaximized(win)) {
                state.moveTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            const actor = win.get_compositor_private();
            const rect = win.get_frame_rect();
            const ready = actor && actor.visible && rect.width > 0 && rect.height > 0;
            if (ready) {
                const inCorner = this._moveToCorner(win);
                if (inCorner && ++moved >= 2) {
                    state.moveTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
            }
            if (++tries >= 40) { // give up after ~6 s
                state.moveTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    /* Returns true if the window was already in the corner. */
    _moveToCorner(win) {
        const rect = win.get_frame_rect();
        const area = win.get_work_area_current_monitor();
        const margin = this._settings.get_int('corner-margin');
        const x = Math.max(area.x, area.x + area.width - rect.width - margin);
        const y = Math.max(area.y, area.y + area.height - rect.height - margin);
        if (Math.abs(x - rect.x) <= 1 && Math.abs(y - rect.y) <= 1)
            return true;
        win.move_frame(true, x, y);
        return false;
    }
}
