# PiP Always on Top

**Keeps Picture-in-Picture windows from any app above other windows, on every workspace, and moves them to the bottom-right corner.**

GNOME on Wayland doesn't let apps keep their own PiP windows on top, so Firefox, Chrome and friends' video pop-outs disappear behind whatever you click next. This extension spots PiP windows when they open and:

- makes them **always on top**;
- shows them **on all workspaces** (optional);
- moves them to the **bottom-right corner** of the screen, with a configurable gap (optional);
- brings the **browser window to the front** when you press the PiP window's restore ("back to tab") button, like on Windows (optional). Closing or minimising the PiP window leaves your windows alone.

PiP windows are recognised by their window title. It knows the titles used by Firefox and Chromium-based browsers (Chrome, Brave, Edge, Vivaldi, Opera, …) in many languages, and only matches whole titles, so a normal tab called "Picture in picture explained" is left alone. Other apps can be added in the settings.

It is written to avoid the shell crashes some older PiP extensions cause: all window changes happen outside Mutter's signal handlers, and windows that have closed are never touched.

## Requirements

- GNOME Shell 45 – 50

## Install

```bash
git clone https://github.com/manor7777/pip-always-on-top
cd pip-always-on-top
make install
gnome-extensions enable pip-always-on-top@manor7777.github.io
```

Log out and back in once: on Wayland, GNOME only discovers new extensions at login. For development, `make link` symlinks the checkout into your extensions folder instead.

## Settings

`gnome-extensions prefs pip-always-on-top@manor7777.github.io`

| Setting | Default |
|---|---|
| Show on all workspaces | on |
| Move to bottom-right corner when a PiP window opens | on |
| Gap from screen edge | 24 px |
| Restore button brings the browser to the front | on |
| Extra PiP window titles (case-insensitive, matched as substrings) | none |

## License

[MIT](LICENSE)
