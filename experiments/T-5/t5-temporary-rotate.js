import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const BUS = 'org.gnome.Mutter.DisplayConfig';
const PATH = '/org/gnome/Mutter/DisplayConfig';
const IFACE = 'org.gnome.Mutter.DisplayConfig';
// GNOME 51.2: GetCurrentState 运行时回 v2 布局（monitor 身份 a(ssss) + logical props），
// ApplyMonitorsConfig 仍接收旧布局（monitor = (connector, mode, props)）。
const STATE_TYPE = new GLib.VariantType('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})');
const XML_PATH = GLib.get_home_dir() + '/.config/monitors.xml';

function xmlInfo() {
    const f = Gio.File.new_for_path(XML_PATH);
    if (!f.query_exists(null))
        return { exists: false };
    const [ok, bytes] = f.load_contents(null);
    const hash = ok ? GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes) : null;
    const st = f.query_info('time::modified,standard::size', Gio.FileQueryInfoFlags.NONE, null);
    return { exists: true, size: bytes.length, mtime: st.get_attribute_uint64('time::modified'), hash };
}

function getState() {
    const reply = Gio.DBus.session.call_sync(BUS, PATH, IFACE, 'GetCurrentState', null, STATE_TYPE, Gio.DBusCallFlags.NONE, 5000, null);
    return {
        serial: reply.get_child_value(0).get_uint32(),
        monitors: reply.get_child_value(1),
        logical: reply.get_child_value(2),
        props: reply.get_child_value(3),
    };
}

function dictGetBool(dict, key) {
    for (let i = 0; i < dict.n_children(); i++) {
        const entry = dict.get_child_value(i);
        if (entry.get_child_value(0).get_string()[0] !== key)
            continue;
        const val = entry.get_child_value(1);
        let inner = val;
        while (inner.get_type_string() === 'v')
            inner = inner.get_variant();
        return inner.get_boolean();
    }
    return null;
}

function currentModes(monitors) {
    const map = {};
    for (let i = 0; i < monitors.n_children(); i++) {
        const m = monitors.get_child_value(i);
        const connector = m.get_child_value(0).get_child_value(0).get_string()[0];
        const modes = m.get_child_value(1);
        let picked = null;
        for (let j = 0; j < modes.n_children(); j++) {
            const modeName = modes.get_child_value(j).get_child_value(0).get_string()[0];
            if (!picked)
                picked = modeName;
            if (dictGetBool(modes.get_child_value(j).get_child_value(6), 'is-current') === true) {
                picked = modeName;
                break;
            }
        }
        map[connector] = picked;
    }
    return map;
}

function describe(logical) {
    const out = [];
    for (let i = 0; i < logical.n_children(); i++) {
        const lm = logical.get_child_value(i);
        const mons = lm.get_child_value(5);
        const list = [];
        for (let j = 0; j < mons.n_children(); j++)
            list.push(mons.get_child_value(j).get_child_value(0).get_string()[0]);
        out.push({
            x: lm.get_child_value(0).get_int32(), y: lm.get_child_value(1).get_int32(),
            scale: lm.get_child_value(2).get_double(), transform: lm.get_child_value(3).get_uint32(),
            primary: lm.get_child_value(4).get_boolean(), monitors: list,
        });
    }
    return out;
}

function buildLogicalOld(state, transformOverride) {
    const modes = currentModes(state.monitors);
    const logical = state.logical;
    const b = new GLib.VariantBuilder(new GLib.VariantType('a(iiduba(ssa{sv}))'));
    for (let i = 0; i < logical.n_children(); i++) {
        const lm = logical.get_child_value(i);
        const t = transformOverride === null ? lm.get_child_value(3).get_uint32() : transformOverride;
        const mons = lm.get_child_value(5);
        const pairs = [];
        for (let j = 0; j < mons.n_children(); j++) {
            const connector = mons.get_child_value(j).get_child_value(0).get_string()[0];
            pairs.push([connector, modes[connector], {}]);
        }
        const monOld = new GLib.Variant('a(ssa{sv})', pairs);
        const elem = GLib.Variant.new_tuple([
            GLib.Variant.new_int32(lm.get_child_value(0).get_int32()),
            GLib.Variant.new_int32(lm.get_child_value(1).get_int32()),
            GLib.Variant.new_double(lm.get_child_value(2).get_double()),
            GLib.Variant.new_uint32(t),
            GLib.Variant.new_boolean(lm.get_child_value(4).get_boolean()),
            monOld,
        ]);
        b.add_value(elem);
    }
    return b.end();
}

const mode = ARGV[0] ?? 'show';
if (mode === 'show' || mode === 'state') {
    const s = getState();
    print('serial=' + s.serial);
    print('logical=' + JSON.stringify(describe(s.logical)));
    print('modes=' + JSON.stringify(currentModes(s.monitors)));
    print('xml=' + JSON.stringify(xmlInfo()));
} else if (mode === 'apply') {
    const transform = parseInt(ARGV[1] ?? '1', 10);
    const s = getState();
    print('BEFORE serial=' + s.serial + ' logical=' + JSON.stringify(describe(s.logical)) + ' xml=' + JSON.stringify(xmlInfo()));
    const logicalOld = buildLogicalOld(s, transform);
    const params = GLib.Variant.new_tuple([
        GLib.Variant.new_uint32(s.serial), GLib.Variant.new_uint32(1), logicalOld, s.props]);
    Gio.DBus.session.call_sync(BUS, PATH, IFACE, 'ApplyMonitorsConfig', params, null, Gio.DBusCallFlags.NONE, 8000, null);
    print('APPLIED transform=' + transform);
    GLib.usleep(800000);
    const s2 = getState();
    print('AFTER serial=' + s2.serial + ' logical=' + JSON.stringify(describe(s2.logical)) + ' xml=' + JSON.stringify(xmlInfo()));
} else {
    print('usage: t5.js show|state|apply <transform>');
}
