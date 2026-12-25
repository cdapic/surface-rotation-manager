// 纯逻辑测试：gjs -m tests/privileged.test.js
import {PrivilegedActions, PROXY_UNIT, classifyRestartError} from '../lib/privileged.js';

let failures = 0;
let checks = 0;

function assertEqual(actual, expected, label) {
    checks++;
    if (actual !== expected) {
        failures++;
        console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

function assert(condition, label) {
    checks++;
    if (!condition) {
        failures++;
        console.error(`FAIL ${label}`);
    }
}

function makeFakeConn({outcome = 'ok', error = null, throwOnCall = null, inspect = null} = {}) {
    return {
        call(bus, path, iface, method, params, replyType, flags, timeout, cancellable, cb) {
            if (inspect)
                inspect({bus, path, iface, method, params, timeout});
            if (throwOnCall)
                throw throwOnCall;
            cb({
                call_finish() {
                    if (outcome === 'error')
                        throw error ?? new Error('fake error');
                    return null;
                },
            }, null);
        },
    };
}

// 固定单元与参数：RestartUnit('iio-sensor-proxy.service', 'replace')，不接受外部输入
{
    let seen = null;
    const conn = makeFakeConn({inspect: call => {
        seen = call;
    }});
    const actions = new PrivilegedActions({connection: conn, ruleExists: () => true, log: () => {}});
    const r = await actions.restartSensorProxy();
    assertEqual(r.ok, true, 'success ok');
    assertEqual(r.code, 'accepted', 'success code');
    assertEqual(PROXY_UNIT, 'iio-sensor-proxy.service', 'unit name fixed');
    assertEqual(seen.method, 'RestartUnit', 'dbus method');
    assertEqual(seen.bus, 'org.freedesktop.systemd1', 'dbus bus name');
    assertEqual(seen.path, '/org/freedesktop/systemd1', 'dbus object path');
    assertEqual(seen.iface, 'org.freedesktop.systemd1.Manager', 'dbus interface');
    assertEqual(JSON.stringify(seen.params.deepUnpack()), JSON.stringify([PROXY_UNIT, 'replace']), 'fixed params');
    assert(seen.timeout > 0, 'call has timeout');
}

// 规则未安装 → 不发 D-Bus 调用（避免 systemd 默认策略弹认证框），明确 denied
{
    let called = 0;
    const conn = {
        call() {
            called++;
        },
    };
    const actions = new PrivilegedActions({connection: conn, ruleExists: () => false, log: () => {}});
    const r = await actions.restartSensorProxy();
    assertEqual(r.ok, false, 'no rule ok=false');
    assertEqual(r.code, 'denied', 'no rule code');
    assert(r.detail.includes('install-privileged.sh'), 'no rule detail points to installer');
    assertEqual(called, 0, 'no rule does not call dbus');
}

// Polkit 拒绝（规则在位但会话非 active）→ 明确 denied，不静默
{
    let logged = '';
    const conn = makeFakeConn({
        outcome: 'error',
        error: new Error('GDBus.Error:org.freedesktop.DBus.Error.AccessDenied: Interactive authentication required.'),
    });
    const actions = new PrivilegedActions({connection: conn, ruleExists: () => true, log: m => {
        logged = m;
    }});
    const r = await actions.restartSensorProxy();
    assertEqual(r.ok, false, 'denied ok=false');
    assertEqual(r.code, 'denied', 'denied code');
    assert(r.detail.includes('Polkit'), 'denied detail mentions Polkit');
    assert(logged.includes('denied'), 'denied logged');
}

// 单元不存在 → no-unit
{
    const conn = makeFakeConn({outcome: 'error', error: new Error('Unit iio-sensor-proxy.service not loaded.')});
    const r = await new PrivilegedActions({connection: conn, ruleExists: () => true, log: () => {}}).restartSensorProxy();
    assertEqual(r.ok, false, 'no-unit ok=false');
    assertEqual(r.code, 'no-unit', 'no-unit code');
}

// 超时 → timeout
{
    const conn = makeFakeConn({outcome: 'error', error: new Error('Timeout was reached')});
    const r = await new PrivilegedActions({connection: conn, ruleExists: () => true, log: () => {}}).restartSensorProxy();
    assertEqual(r.code, 'timeout', 'timeout code');
}

// 其他错误 → error 且保留原文
{
    const conn = makeFakeConn({outcome: 'error', error: new Error('weird dbus failure')});
    const r = await new PrivilegedActions({connection: conn, ruleExists: () => true, log: () => {}}).restartSensorProxy();
    assertEqual(r.code, 'error', 'generic error code');
    assert(r.detail.includes('weird dbus failure'), 'generic error keeps message');
}

// 调用自身抛错 → error，不抛出异常
{
    const conn = makeFakeConn({throwOnCall: new Error('bus gone')});
    const r = await new PrivilegedActions({connection: conn, ruleExists: () => true, log: () => {}}).restartSensorProxy();
    assertEqual(r.ok, false, 'throw ok=false');
    assertEqual(r.code, 'error', 'throw code');
    assert(r.detail.includes('bus gone'), 'throw detail');
}

// 错误分类边界
{
    assertEqual(classifyRestartError('AccessDenied: Not Authorized').code, 'denied', 'classify denied');
    assertEqual(classifyRestartError('No authentication agent found').code, 'denied', 'classify no agent');
    assertEqual(classifyRestartError('No such unit').code, 'no-unit', 'classify no unit');
    assertEqual(classifyRestartError('Method timed out').code, 'timeout', 'classify timeout');
    assertEqual(classifyRestartError('something else').code, 'error', 'classify fallback');
    assertEqual(classifyRestartError('').code, 'error', 'classify empty');
}

if (failures === 0) {
    console.log(`OK: privileged ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: privileged ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
