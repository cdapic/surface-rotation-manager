// T-4 实验客户端：以独立 sender 向 iio-sensor-proxy 认领加速度计，记录方向属性变化，结束释放。
// 用法: gjs -m t4-client.js [--duration 秒] [--stop-file 路径] [--label 名称]
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const BUS = 'net.hadess.SensorProxy';
const PATH = '/net/hadess/SensorProxy';
const IFACE = 'net.hadess.SensorProxy';

let durationSec = 12;
let stopFile = null;
let label = 't4';
for (let i = 0; i < ARGV.length; i++) {
    const a = ARGV[i];
    if (a === '--duration' && ARGV[i + 1]) { durationSec = parseInt(ARGV[++i], 10); continue; }
    if (a === '--stop-file' && ARGV[i + 1]) { stopFile = ARGV[++i]; continue; }
    if (a === '--label' && ARGV[i + 1]) { label = ARGV[++i]; continue; }
}
durationSec = Number.isFinite(durationSec) ? durationSec : 12;

const bus = Gio.DBus.system;
const loop = GLib.MainLoop.new(null, false);
const ts = () => GLib.DateTime.new_now_local().format('%H:%M:%S');
const log = msg => print(`[${ts()}] [${label}] ${msg}`);
const uv = v => (v && typeof v.deepUnpack === 'function') ? v.deepUnpack() : v;

function getAll() {
    try {
        const reply = bus.call_sync(BUS, PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', [IFACE]), null, Gio.DBusCallFlags.NONE, 3000, null);
        const props = reply.deepUnpack()[0];
        return props;
    } catch (e) {
        return { error: e.message };
    }
}

function callMethod(method) {
    try {
        bus.call_sync(BUS, PATH, IFACE, method, null, null, Gio.DBusCallFlags.NONE, 5000, null);
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

log('ALL before: ' + JSON.stringify(Object.fromEntries(Object.entries(getAll()).map(([k, v]) => [k, uv(v)]))));
const sigId = bus.signal_subscribe(BUS, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', PATH, null,
    Gio.DBusSignalFlags.NONE, (_b, _s, _p, _i, _sig, params) => {
        try {
            const [iface, changed] = params.deepUnpack();
            if (iface !== IFACE)
                return;
            const names = Object.keys(changed ?? {});
            if (names.some(n => n.startsWith('Accelerometer')))
                log('EVENT ' + JSON.stringify(Object.fromEntries(names.map(n => [n, uv(changed[n])]))));
        } catch (e) {
            log('EVENT parse error: ' + e.message);
        }
    });

const claim = callMethod('ClaimAccelerometer');
log('CLAIM ' + JSON.stringify(claim));
if (!claim.ok) {
    bus.signal_unsubscribe(sigId);
    loop.quit();
}

let elapsed = 0;
const tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    const props = getAll();
    log('SAMPLE orientation=' + uv(props.AccelerometerOrientation) + ' tilt=' + uv(props.AccelerometerTilt) + (props.error ? ' error=' + props.error : ''));
    elapsed += 1;
    const stopped = stopFile && GLib.file_test(stopFile, GLib.FileTest.EXISTS);
    if (stopped || elapsed >= durationSec) {
        const release = callMethod('ReleaseAccelerometer');
        log('RELEASE ' + JSON.stringify(release));
        log('ALL after: ' + JSON.stringify(Object.fromEntries(Object.entries(getAll()).map(([k, v]) => [k, uv(v)]))));
        if (stopFile && stopped)
            GLib.unlink(stopFile);
        loop.quit();
        return GLib.SOURCE_REMOVE;
    }
    return GLib.SOURCE_CONTINUE;
});

loop.run();
if (tickId) {
    // loop already quit; nothing to remove
}
bus.signal_unsubscribe(sigId);
