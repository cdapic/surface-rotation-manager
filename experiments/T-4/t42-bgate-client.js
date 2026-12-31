// T-4.2 实验客户端：B 闸门态（Mutter 认领失败卡死）下，独立 sender 认领加速度计、
// 读方向、并用 ApplyMonitorsConfig(temporary) 自管旋转，退出时还原并释放。
// 用法: gjs -m t42-bgate-client.js [--duration 秒默认 90] [--no-apply] [--label 名称]
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const SENSOR_BUS = 'net.hadess.SensorProxy';
const SENSOR_PATH = '/net/hadess/SensorProxy';
const SENSOR_IFACE = 'net.hadess.SensorProxy';
const DC_BUS = 'org.gnome.Mutter.DisplayConfig';
const DC_PATH = '/org/gnome/Mutter/DisplayConfig';
const DC_IFACE = 'org.gnome.Mutter.DisplayConfig';
// GNOME 51.2: GetCurrentState 回 v2 布局；ApplyMonitorsConfig 仍收旧布局（见 T-5）。
const STATE_TYPE = new GLib.VariantType('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})');
const OLD_LOGICAL_TYPE = 'a(iiduba(ssa{sv}))';

const TRANSFORM = { 'normal': 0, 'left-up': 1, 'bottom-up': 2, 'right-up': 3 };

let durationSec = 90;
let applyRotation = true;
let label = 't42';
for (let i = 0; i < ARGV.length; i++) {
    const a = ARGV[i];
    if (a === '--duration' && ARGV[i + 1]) { durationSec = parseInt(ARGV[++i], 10); continue; }
    if (a === '--no-apply') { applyRotation = false; continue; }
    if (a === '--label' && ARGV[i + 1]) { label = ARGV[++i]; continue; }
}
if (!Number.isFinite(durationSec) || durationSec <= 0)
    durationSec = 90;

const sys = Gio.DBus.system;
const session = Gio.DBus.session;
const loop = GLib.MainLoop.new(null, false);
const ts = () => GLib.DateTime.new_now_local().format('%H:%M:%S.%f').slice(0, 12);
const log = msg => print(`[${ts()}] [${label}] ${msg}`);
const uv = v => (v && typeof v.deepUnpack === 'function') ? v.deepUnpack() : v;

function dictGetBool(dict, key) {
    for (let i = 0; i < dict.n_children(); i++) {
        const entry = dict.get_child_value(i);
        if (entry.get_child_value(0).get_string()[0] !== key)
            continue;
        let inner = entry.get_child_value(1);
        while (inner.get_type_string() === 'v')
            inner = inner.get_variant();
        return inner.get_boolean();
    }
    return null;
}

function getState() {
    const reply = session.call_sync(DC_BUS, DC_PATH, DC_IFACE, 'GetCurrentState', null,
        STATE_TYPE, Gio.DBusCallFlags.NONE, 5000, null);
    return {
        serial: reply.get_child_value(0).get_uint32(),
        monitors: reply.get_child_value(1),
        logical: reply.get_child_value(2),
        props: reply.get_child_value(3),
    };
}

function currentModes(monitors) {
    const map = {};
    for (let i = 0; i < monitors.n_children(); i++) {
        const m = monitors.get_child_value(i);
        const connector = m.get_child_value(0).get_child_value(0).get_string()[0];
        const modes = m.get_child_value(1);
        let picked = null;
        for (let j = 0; j < modes.n_children(); j++) {
            const name = modes.get_child_value(j).get_child_value(0).get_string()[0];
            if (!picked)
                picked = name;
            if (dictGetBool(modes.get_child_value(j).get_child_value(6), 'is-current') === true) {
                picked = name;
                break;
            }
        }
        map[connector] = picked;
    }
    return map;
}

function describeLogical(logical) {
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

function buildLogicalOld(state, transform) {
    const modes = currentModes(state.monitors);
    const logical = state.logical;
    const b = new GLib.VariantBuilder(new GLib.VariantType(OLD_LOGICAL_TYPE));
    for (let i = 0; i < logical.n_children(); i++) {
        const lm = logical.get_child_value(i);
        const t = transform === null ? lm.get_child_value(3).get_uint32() : transform;
        const mons = lm.get_child_value(5);
        const pairs = [];
        for (let j = 0; j < mons.n_children(); j++) {
            const connector = mons.get_child_value(j).get_child_value(0).get_string()[0];
            pairs.push([connector, modes[connector], {}]);
        }
        b.add_value(GLib.Variant.new_tuple([
            GLib.Variant.new_int32(lm.get_child_value(0).get_int32()),
            GLib.Variant.new_int32(lm.get_child_value(1).get_int32()),
            GLib.Variant.new_double(lm.get_child_value(2).get_double()),
            GLib.Variant.new_uint32(t),
            GLib.Variant.new_boolean(lm.get_child_value(4).get_boolean()),
            new GLib.Variant('a(ssa{sv})', pairs),
        ]));
    }
    return b.end();
}

function applyTransform(transform) {
    try {
        const s = getState();
        const logicalOld = buildLogicalOld(s, transform);
        const params = GLib.Variant.new_tuple([
            GLib.Variant.new_uint32(s.serial), GLib.Variant.new_uint32(1), logicalOld, s.props]);
        session.call_sync(DC_BUS, DC_PATH, DC_IFACE, 'ApplyMonitorsConfig', params, null,
            Gio.DBusCallFlags.NONE, 8000, null);
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

function getAll() {
    try {
        const reply = sys.call_sync(SENSOR_BUS, SENSOR_PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', [SENSOR_IFACE]), null, Gio.DBusCallFlags.NONE, 3000, null);
        const props = reply.deepUnpack()[0];
        return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, uv(v)]));
    } catch (e) {
        return { error: e.message };
    }
}

function callSensor(method) {
    try {
        sys.call_sync(SENSOR_BUS, SENSOR_PATH, SENSOR_IFACE, method, null, null,
            Gio.DBusCallFlags.NONE, 5000, null);
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

let baseline = null;
let applied = null;
try {
    const st = getState();
    const d = describeLogical(st.logical);
    log('DISPLAY logical=' + JSON.stringify(d));
    baseline = d.length === 1 ? d[0].transform : null;
    log('BASELINE transform=' + baseline + (d.length === 1 ? '' : ' (多逻辑显示器，不执行 apply)'));
} catch (e) {
    log('DISPLAY ERROR ' + e.message);
}

const before = getAll();
log('ALL before: ' + JSON.stringify(before));
const claim = callSensor('ClaimAccelerometer');
log('CLAIM ' + JSON.stringify(claim));

let desired = TRANSFORM[before.AccelerometerOrientation] ?? null;
if (applyRotation && claim.ok && baseline !== null && desired !== null && desired !== baseline) {
    const r = applyTransform(desired);
    log('APPLY ' + JSON.stringify({ orientation: before.AccelerometerOrientation, transform: desired, ...r }));
    if (r.ok)
        applied = desired;
}

const sigId = sys.signal_subscribe(SENSOR_BUS, 'org.freedesktop.DBus.Properties',
    'PropertiesChanged', SENSOR_PATH, null, Gio.DBusSignalFlags.NONE,
    (_b, _s, _p, _i, _sig, params) => {
        try {
            const [iface, changed] = params.deepUnpack();
            if (iface !== SENSOR_IFACE)
                return;
            const names = Object.keys(changed ?? {});
            if (!names.some(n => n.startsWith('Accelerometer')))
                return;
            log('EVENT ' + JSON.stringify(Object.fromEntries(names.map(n => [n, uv(changed[n])]))));
            const o = uv(changed.AccelerometerOrientation);
            if (o === undefined)
                return;
            const t = TRANSFORM[o] ?? null;
            if (!applyRotation || !claim.ok || baseline === null || t === null || t === applied)
                return;
            const r = applyTransform(t);
            log('APPLY ' + JSON.stringify({ orientation: o, transform: t, ...r }));
            if (r.ok)
                applied = t;
        } catch (e) {
            log('EVENT parse error: ' + e.message);
        }
    });

let elapsed = 0;
let tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    const props = getAll();
    const cur = (() => {
        try {
            const st = getState();
            return JSON.stringify(describeLogical(st.logical).map(d => ({ t: d.transform, m: d.monitors })));
        } catch (e) {
            return 'ERR:' + e.message;
        }
    })();
    log('SAMPLE orientation=' + props.AccelerometerOrientation + ' tilt=' + props.AccelerometerTilt +
        ' claimed=' + props.HasAccelerometer + ' display=' + cur + (props.error ? ' error=' + props.error : ''));
    elapsed += 1;
    if (elapsed >= durationSec) {
        tickId = 0;
        loop.quit();
        return GLib.SOURCE_REMOVE;
    }
    return GLib.SOURCE_CONTINUE;
});

loop.run();
if (tickId)
    GLib.source_remove(tickId);
sys.signal_unsubscribe(sigId);

if (applied !== null && baseline !== null && applied !== baseline) {
    const r = applyTransform(baseline);
    log('RESTORE ' + JSON.stringify({ transform: baseline, ...r }));
}
const release = callSensor('ReleaseAccelerometer');
log('RELEASE ' + JSON.stringify(release));
log('ALL after: ' + JSON.stringify(getAll()));
