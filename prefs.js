import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PANEL_POSITION_KEY = 'panel-position';
const POSITION_VALUES = ['left', 'right'];

export default class SurfaceRotationManagerPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({title: '顶栏'});
        page.add(group);

        const model = Gtk.StringList.new(['左侧', '右侧']);
        const row = new Adw.ComboRow({
            title: '图标位置',
            model,
        });

        const stored = settings.get_string(PANEL_POSITION_KEY);
        row.selected = stored === 'left' ? 0 : 1;
        group.add(row);

        row.connect('notify::selected', () => {
            const value = POSITION_VALUES[row.selected];
            if (!value || settings.get_string(PANEL_POSITION_KEY) === value)
                return;
            settings.set_string(PANEL_POSITION_KEY, value);
        });

        window.add(page);
    }
}
