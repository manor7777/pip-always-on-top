import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class PipAlwaysOnTopPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Picture-in-Picture windows',
            description: 'PiP windows always stay above other windows.',
        });
        page.add(group);

        const stick = new Adw.SwitchRow({title: 'Show on all workspaces'});
        settings.bind('stick', stick, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(stick);

        const move = new Adw.SwitchRow({
            title: 'Move to bottom-right corner',
            subtitle: 'When a PiP window opens',
        });
        settings.bind('move-to-corner', move, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(move);

        const margin = new Adw.SpinRow({
            title: 'Gap from screen edge',
            subtitle: 'Pixels',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 400, step_increment: 4}),
        });
        settings.bind('corner-margin', margin, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('move-to-corner', margin, 'sensitive', Gio.SettingsBindFlags.GET);
        group.add(margin);

        const raise = new Adw.SwitchRow({
            title: 'Restore button brings the browser to the front',
            subtitle: 'When you press “back to tab” in a PiP window',
        });
        settings.bind('raise-on-restore', raise, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(raise);

        const extraGroup = new Adw.PreferencesGroup({
            title: 'Other apps',
            description: 'Firefox, Chrome, Brave, Chromium and Foyer are detected already. ' +
                'Add text from another app’s PiP window title (comma-separated).',
        });
        page.add(extraGroup);
        const extra = new Adw.EntryRow({title: 'Extra PiP window titles'});
        extra.text = settings.get_strv('extra-titles').join(', ');
        extra.connect('changed', () => {
            settings.set_strv('extra-titles',
                extra.text.split(',').map(s => s.trim()).filter(s => s.length));
        });
        extraGroup.add(extra);

        window.add(page);
    }
}
