// 纯逻辑 + 注入式测试：gjs -m tests/rotationController.test.js
import GLib from 'gi://GLib';
import {
    RotationController,
    buildTemporaryRotation,
    orientationToTransform,
    shouldActivate,
} from '../lib/rotationController.js';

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

const EMPTY_DICT = () => new GLib.Variant('a{sv}', {});

function makeDict(entries) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a{sv}'));
    for (const [key, value] of Object.entries(entries)) {
        builder.add_value(GLib.Variant.new_dict_entry(
            GLib.Variant.new_string(key), GLib.Variant.new_variant(value)));
    }
    return builder.end();
}

function makeMode(name, {isCurrent = null} = {}) {
    const props = isCurrent === null ? EMPTY_DICT() : makeDict({
        'is-current': GLib.Variant.new_boolean(isCurrent),
    });
    return GLib.Variant.new_tuple([
        GLib.Variant.new_string(name),
        GLib.Variant.new_int32(1920),
        GLib.Variant.new_int32(1280),
        GLib.Variant.new_double(60),
        GLib.Variant.new_double(1),
        new GLib.Variant('ad', [1.0]),
        props,
    ]);
}

function makeMonitors(connectors) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a((ssss)a(siiddada{sv})a{sv})'));
    for (const connector of connectors) {
        const identity = new GLib.Variant('(ssss)', [
            connector.name, 'BOE', '0x0001', '0x00000000',
        ]);
        const modesBuilder = new GLib.VariantBuilder(new GLib.VariantType('a(siiddada{sv})'));
        for (const mode of connector.modes)
            modesBuilder.add_value(makeMode(mode.name, {isCurrent: mode.isCurrent ?? null}));
        const monitor = GLib.Variant.new_tuple([identity, modesBuilder.end(), EMPTY_DICT()]);
        builder.add_value(monitor);
    }
    return builder.end();
}

function makeLogical(specs) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a(iiduba(ssss)a{sv})'));
    for (const spec of specs) {
        builder.add_value(GLib.Variant.new_tuple([
            GLib.Variant.new_int32(spec.x ?? 0),
            GLib.Variant.new_int32(spec.y ?? 0),
            GLib.Variant.new_double(spec.scale ?? 1),
            GLib.Variant.new_uint32(spec.transform ?? 0),
            GLib.Variant.new_boolean(spec.primary ?? true),
            new GLib.Variant('a(ssss)', [[spec.connector ?? 'eDP-1', 'BOE', '0x0001', '0x00000000']]),
            EMPTY_DICT(),
        ]));
    }
    return builder.end();
}

function makeState({
    serial = 1,
    connectors = [{
        name: 'eDP-1',
        modes: [
            {name: '1280x800@60.000', isCurrent: false},
            {name: '1920x1280@60.000', isCurrent: true},
        ],
    }],
    logical = [{connector: 'eDP-1', x: 0, y: 0, scale: 1, transform: 0, primary: true}],
    properties = makeDict({keep: GLib.Variant.new_string('yes')}),
} = {}) {
    return {
        serial,
        monitors: makeMonitors(connectors),
        logical: makeLogical(logical),
        properties,
    };
}

function eligibleInput(overrides = {}) {
    const base = {
        sessionMode: 'user',
        screenLocked: false,
        healthState: 'S_LIMITED_BY_POLICY',
        sensor: {hasAccelerometer: true, state: 'live'},
        mutter: {managed: false},
        policy: {lock: false, touchMode: false},
    };
    return {
        ...base,
        ...overrides,
        sensor: {...base.sensor, ...(overrides.sensor ?? {})},
        mutter: {...base.mutter, ...(overrides.mutter ?? {})},
        policy: {...base.policy, ...(overrides.policy ?? {})},
    };
}

// orientationToTransform
{
    assertEqual(orientationToTransform('normal'), 0, 'transform normal');
    assertEqual(orientationToTransform('left-up'), 1, 'transform left-up');
    assertEqual(orientationToTransform('bottom-up'), 2, 'transform bottom-up');
    assertEqual(orientationToTransform('right-up'), 3, 'transform right-up');
    assertEqual(orientationToTransform('undefined'), null, 'transform sentinel');
    assertEqual(orientationToTransform(''), null, 'transform empty');
    assertEqual(orientationToTransform(null), null, 'transform null');
}

// shouldActivate 条件矩阵
{
    const ok = shouldActivate(eligibleInput());
    assertEqual(ok.ok, true, 'activate eligible ok');
    assertEqual(ok.reason, 'ok', 'activate eligible reason');

    assertEqual(shouldActivate(eligibleInput({sessionMode: 'unlock-dialog'})).ok, false, 'deny unlock-dialog');
    assertEqual(shouldActivate(eligibleInput({sessionMode: 'greeter'})).reason, 'session-mode', 'deny session mode reason');
    assertEqual(shouldActivate(eligibleInput({sessionMode: undefined})).ok, false, 'deny missing session mode');
    assertEqual(shouldActivate(eligibleInput({screenLocked: true})).reason, 'screen-locked', 'deny screen locked');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_BROKEN_HARDWARE'})).reason, 'broken-hardware', 'deny broken hardware');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_BROKEN_SENSOR'})).reason, 'broken-sensor', 'deny broken sensor');
    assertEqual(shouldActivate(eligibleInput({mutter: {managed: true}})).reason, 'mutter-managed', 'deny mutter managed');
    assertEqual(shouldActivate(eligibleInput({policy: {lock: true}})).reason, 'orientation-locked', 'deny orientation locked');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: true}})).reason, 'touch-mode', 'deny touch mode true');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: null}})).reason, 'touch-mode', 'deny touch mode unknown');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_DEGRADED_CLAIM'})).ok, true, 'allow degraded claim if A gate');
    assertEqual(shouldActivate(eligibleInput({policy: {lock: null}})).ok, true, 'allow unknown lock');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: false, lock: true}})).ok, false, 'lock wins over touch mode');
    assertEqual(shouldActivate(eligibleInput({
        sessionMode: 'unlock-dialog',
        mutter: {managed: true},
    })).reason, 'session-mode', 'session mode checked first');
}

// buildTemporaryRotation：v2 样例 → 旧布局
{
    const state = makeState({serial: 7});
    const built = buildTemporaryRotation(state, 3);
    assert(!built.error, 'build no error');
    assertEqual(built.serial, 7, 'build serial');
    const params = built.params;
    assertEqual(params.get_child_value(0).get_uint32(), 7, 'params serial');
    assertEqual(params.get_child_value(1).get_uint32(), 1, 'params temporary method');
    const logical = params.get_child_value(2);
    assertEqual(logical.n_children(), 1, 'params logical count');
    const lm = logical.get_child_value(0);
    assertEqual(lm.get_child_value(0).get_int32(), 0, 'params logical x');
    assertEqual(lm.get_child_value(1).get_int32(), 0, 'params logical y');
    assertEqual(lm.get_child_value(2).get_double(), 1, 'params logical scale');
    assertEqual(lm.get_child_value(3).get_uint32(), 3, 'params logical transform override');
    assertEqual(lm.get_child_value(4).get_boolean(), true, 'params logical primary');
    const monitors = lm.get_child_value(5);
    assertEqual(monitors.n_children(), 1, 'params monitor count');
    const monitor = monitors.get_child_value(0);
    assertEqual(monitor.get_child_value(0).get_string()[0], 'eDP-1', 'params monitor connector');
    assertEqual(monitor.get_child_value(1).get_string()[0], '1920x1280@60.000', 'params is-current mode');
    assertEqual(monitor.get_child_value(2).n_children(), 0, 'params monitor props empty');
    const props = params.get_child_value(3);
    assertEqual(props.get_child_value(0).get_child_value(0).get_string()[0], 'keep', 'params properties preserved key');
    let propValue = props.get_child_value(0).get_child_value(1);
    while (propValue.get_type_string() === 'v')
        propValue = propValue.get_variant();
    assertEqual(propValue.get_string()[0], 'yes', 'params properties preserved value');

    const layoutState = makeState({
        logical: [{connector: 'eDP-1', x: 10, y: 20, scale: 1.25, transform: 0, primary: false}],
    });
    const moved = buildTemporaryRotation(layoutState, 2);
    const movedLm = moved.params.get_child_value(2).get_child_value(0);
    assertEqual(movedLm.get_child_value(0).get_int32(), 10, 'layout x preserved');
    assertEqual(movedLm.get_child_value(1).get_int32(), 20, 'layout y preserved');
    assertEqual(movedLm.get_child_value(2).get_double(), 1.25, 'layout scale preserved');
    assertEqual(movedLm.get_child_value(3).get_uint32(), 2, 'layout transform override');
    assertEqual(movedLm.get_child_value(4).get_boolean(), false, 'layout primary preserved');
}

// buildTemporaryRotation：无 is-current 回退首个 mode；多屏/非法输入拒绝
{
    const fallbackState = makeState({
        connectors: [{
            name: 'eDP-1',
            modes: [
                {name: 'first-mode'},
                {name: 'second-mode'},
            ],
        }],
    });
    const built = buildTemporaryRotation(fallbackState, 1);
    const monitor = built.params.get_child_value(2).get_child_value(0).get_child_value(5).get_child_value(0);
    assertEqual(monitor.get_child_value(1).get_string()[0], 'first-mode', 'mode fallback first');

    const multi = makeState({
        logical: [
            {connector: 'eDP-1', transform: 0},
            {connector: 'HDMI-1', transform: 0},
        ],
        connectors: [
            {name: 'eDP-1', modes: [{name: 'internal'}]},
            {name: 'HDMI-1', modes: [{name: 'external'}]},
        ],
    });
    const multiResult = buildTemporaryRotation(multi, 1);
    assertEqual(multiResult.error, 'multi-monitor', 'reject multi-monitor');
    assertEqual(multiResult.params, undefined, 'reject multi-monitor no params');
    assertEqual(buildTemporaryRotation(makeState({logical: []}), 1).error, 'no-monitor', 'reject no-monitor');
    assertEqual(buildTemporaryRotation(makeState(), 4).error, 'invalid-transform', 'reject invalid transform high');
    assertEqual(buildTemporaryRotation(makeState(), -1).error, 'invalid-transform', 'reject invalid transform low');
    assertEqual(buildTemporaryRotation(makeState(), 1.5).error, 'invalid-transform', 'reject invalid transform float');
    assertEqual(buildTemporaryRotation(null, 1).error, 'invalid-state', 'reject invalid state');
    const missingConnector = makeState({
        logical: [{connector: 'DP-1', transform: 0}],
    });
    assertEqual(buildTemporaryRotation(missingConnector, 1).error, 'mode-not-found:DP-1', 'reject missing connector mode');
}

function createFakeEnv({
    orientation = 'left-up',
    state = makeState(),
    claimError = null,
    applyError = null,
    releaseError = null,
} = {}) {
    const calls = {
        claim: 0,
        release: 0,
        getState: 0,
        apply: [],
        sequence: [],
    };
    let currentState = state;
    let currentOrientation = orientation;
    let currentClaimError = claimError;
    let currentApplyError = applyError;
    let currentReleaseError = releaseError;
    let subscribeCb = null;
    let unsubscribed = 0;

    const fakes = {
        claimAccelerometer: async () => {
            calls.claim++;
            calls.sequence.push('claim');
            if (currentClaimError)
                throw new Error(currentClaimError);
        },
        releaseAccelerometer: async () => {
            calls.release++;
            calls.sequence.push('release');
            if (currentReleaseError)
                throw new Error(currentReleaseError);
        },
        getOrientation: async () => currentOrientation,
        subscribeOrientation: cb => {
            subscribeCb = cb;
            calls.sequence.push('subscribe');
            return () => {
                unsubscribed++;
                calls.sequence.push('unsubscribe');
                subscribeCb = null;
            };
        },
        getCurrentState: async () => {
            calls.getState++;
            calls.sequence.push('getState');
            return currentState;
        },
        applyMonitorsConfig: async params => {
            calls.apply.push(params);
            const transform = params.get_child_value(2).get_child_value(0).get_child_value(3).get_uint32();
            calls.sequence.push(`apply:${transform}`);
            if (currentApplyError)
                throw new Error(currentApplyError);
        },
    };

    return {
        calls,
        fakes,
        get unsubscribed() {
            return unsubscribed;
        },
        get hasSubscriber() {
            return subscribeCb !== null;
        },
        setOrientation(value) {
            currentOrientation = value;
        },
        setState(value) {
            currentState = value;
        },
        setClaimError(value) {
            currentClaimError = value;
        },
        setApplyError(value) {
            currentApplyError = value;
        },
        async emit(value) {
            if (!subscribeCb)
                throw new Error('no orientation subscriber');
            return await subscribeCb(value);
        },
    };
}

function appliedTransforms(paramsList) {
    return paramsList.map(params =>
        params.get_child_value(2).get_child_value(0).get_child_value(3).get_uint32());
}

// 控制器：激活 apply
{
    const env = createFakeEnv({orientation: 'left-up', state: makeState({serial: 5})});
    const events = [];
    const controller = new RotationController({
        ...env.fakes,
        log: () => {},
        onStateChange: status => events.push(status),
    });
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'activate claim once');
    assertEqual(env.calls.release, 0, 'activate no release');
    assertEqual(env.calls.apply.length, 1, 'activate apply once');
    assertEqual(env.calls.apply[0].get_child_value(0).get_uint32(), 5, 'activate apply serial');
    assertEqual(env.calls.apply[0].get_child_value(1).get_uint32(), 1, 'activate apply temporary');
    assertEqual(appliedTransforms(env.calls.apply)[0], 1, 'activate apply left-up transform');
    assertEqual(status.active, true, 'activate status active');
    assertEqual(status.claimed, true, 'activate status claimed');
    assertEqual(status.baseline, 0, 'activate baseline recorded');
    assertEqual(status.appliedTransform, 1, 'activate applied transform');
    assertEqual(status.lastError, null, 'activate no error');
    assert(env.hasSubscriber, 'activate subscribed orientation');
    assert(events.length >= 1, 'activate notified state');
    await controller.destroy();
}

// 控制器：方向变化才 apply，相同不重复
{
    const env = createFakeEnv({orientation: 'left-up'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 1, 'direction initial apply once');

    await env.emit('left-up');
    assertEqual(env.calls.apply.length, 1, 'direction same as applied no duplicate');

    await env.emit('normal');
    assertEqual(env.calls.apply.length, 2, 'direction change applies again');
    assertEqual(appliedTransforms(env.calls.apply)[1], 0, 'direction change normal transform');

    await env.emit('normal');
    assertEqual(env.calls.apply.length, 2, 'direction repeated no duplicate');

    await env.emit('right-up');
    assertEqual(env.calls.apply.length, 3, 'direction change right-up applies');
    assertEqual(appliedTransforms(env.calls.apply)[2], 3, 'direction change right-up transform');

    await env.emit('undefined');
    assertEqual(env.calls.apply.length, 3, 'direction sentinel ignored');
    await controller.destroy();
}

// 控制器：停用先还原 baseline 再 release；A 闸门→非闸门
{
    const env = createFakeEnv({orientation: 'left-up'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    await controller.update(eligibleInput());
    const seqBefore = env.calls.sequence.length;
    const status = await controller.update(eligibleInput({policy: {lock: true}}));
    const seq = env.calls.sequence.slice(seqBefore);
    const restoreIndex = seq.indexOf('apply:0');
    const releaseIndex = seq.indexOf('release');
    assert(restoreIndex >= 0, 'deactivate restores baseline');
    assert(releaseIndex >= 0, 'deactivate releases');
    assert(restoreIndex < releaseIndex, 'deactivate restore before release');
    assertEqual(env.calls.release, 1, 'deactivate release once');
    assertEqual(env.unsubscribed, 1, 'deactivate unsubscribes');
    assertEqual(status.active, false, 'deactivate status inactive');
    assertEqual(status.claimed, false, 'deactivate status unclaimed');
    assertEqual(status.reason, 'orientation-locked', 'deactivate reason recorded');
    assertEqual(status.appliedTransform, 0, 'deactivate applied back to baseline');
    await controller.destroy();
}

// 控制器：激活时 transform 等于当前 transform 跳过 apply；成功清理失败状态
{
    const env = createFakeEnv({orientation: 'normal', state: makeState({
        logical: [{connector: 'eDP-1', transform: 0}],
    }), claimError: 'transient claim failure'});
    const events = [];
    const controller = new RotationController({
        ...env.fakes,
        log: () => {},
        onStateChange: status => events.push(status),
    });
    const failed = await controller.update(eligibleInput());
    assertEqual(failed.failureCount, 1, 'same-transform precondition failure counted');
    assert(failed.lastError.includes('transient claim failure'), 'same-transform precondition lastError');

    env.setClaimError(null);
    const eventsBefore = events.length;
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 0, 'same-transform activation skips apply');
    assertEqual(status.active, true, 'same-transform activation active');
    assertEqual(status.appliedTransform, 0, 'same-transform appliedTransform current');
    assertEqual(status.baseline, 0, 'same-transform baseline preserved');
    assertEqual(status.failureCount, 0, 'same-transform activation clears failure count');
    assertEqual(status.lastError, null, 'same-transform activation clears lastError');
    assert(events.length > eventsBefore, 'same-transform activation notifies');

    await controller.update(eligibleInput({mutter: {managed: true}}));
    assertEqual(env.calls.apply.length, 0, 'same-baseline deactivation skips restore apply');
    assertEqual(env.calls.release, 1, 'same-baseline deactivation releases');
    await controller.destroy();
}

// 控制器：claim 连续失败 3 次后本会话停用
{
    const env = createFakeEnv({claimError: 'claim failed'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const s1 = await controller.update(eligibleInput());
    assertEqual(s1.active, false, 'claim fail 1 inactive');
    assertEqual(s1.failureCount, 1, 'claim fail 1 count');
    assert(s1.lastError.includes('claim failed'), 'claim fail 1 lastError');
    await controller.update(eligibleInput());
    const s3 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 3, 'claim attempted 3 times');
    assertEqual(s3.stoppedReason, 'failure-limit', 'claim fail stoppedReason');
    assertEqual(s3.reason, 'failure-limit', 'claim fail status reason');
    assertEqual(s3.failureCount, 3, 'claim fail count 3');
    await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 3, 'stopped route B no further claim');
    assertEqual(env.calls.apply.length, 0, 'claim failure never applies');
    await controller.destroy();
}

// 控制器：apply 连续失败 3 次后释放并停用
{
    const env = createFakeEnv({applyError: 'apply failed'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const s1 = await controller.update(eligibleInput());
    assertEqual(s1.active, false, 'apply fail 1 inactive');
    assertEqual(s1.claimed, false, 'apply fail 1 released');
    assertEqual(env.calls.release, 1, 'apply fail 1 release called');
    assertEqual(env.unsubscribed, 1, 'apply fail 1 unsubscribed');
    assert(s1.lastError.includes('apply failed'), 'apply fail 1 lastError');
    assertEqual(s1.failureCount, 1, 'apply fail 1 count');

    await controller.update(eligibleInput());
    const s3 = await controller.update(eligibleInput());
    assertEqual(s3.stoppedReason, 'failure-limit', 'apply fail stoppedReason');
    assertEqual(env.calls.apply.length, 3, 'apply attempted 3 times');
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 3, 'apply stopped no further apply');
    assertEqual(env.calls.release, 3, 'each failed activation releases');
    await controller.destroy();
}

// 控制器：多屏拒绝不旋转
{
    const multiState = makeState({
        logical: [
            {connector: 'eDP-1', transform: 0},
            {connector: 'HDMI-1', transform: 0},
        ],
        connectors: [
            {name: 'eDP-1', modes: [{name: 'internal'}]},
            {name: 'HDMI-1', modes: [{name: 'external'}]},
        ],
    });
    const env = createFakeEnv({orientation: 'left-up', state: multiState});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 0, 'multi-monitor no apply');
    assertEqual(status.active, false, 'multi-monitor inactive');
    assertEqual(status.reason, 'multi-monitor', 'multi-monitor reason');
    assertEqual(env.calls.release, 1, 'multi-monitor releases claim');
    assertEqual(status.failureCount, 0, 'multi-monitor not counted as failure');
    await controller.destroy();
}

// 控制器：destroy 清理信号、还原并 release，幂等
{
    const env = createFakeEnv({orientation: 'left-up'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 1, 'destroy precondition applied');
    const promise = controller.destroy();
    assertEqual(env.unsubscribed, 1, 'destroy unsubscribes synchronously');
    const status = await promise;
    assertEqual(env.calls.apply.length, 2, 'destroy restores baseline');
    assertEqual(appliedTransforms(env.calls.apply)[1], 0, 'destroy restore transform 0');
    assertEqual(env.calls.release, 1, 'destroy releases claim');
    assertEqual(status.active, false, 'destroy status inactive');
    assertEqual(status.reason, 'destroyed', 'destroy status reason');
    assertEqual(status.baseline, 0, 'destroy status keeps baseline');
    assertEqual(status.appliedTransform, 0, 'destroy status applied baseline');
    const seqBefore = env.calls.sequence.length;
    await controller.destroy();
    assertEqual(env.calls.sequence.length, seqBefore, 'destroy idempotent no extra calls');
    assertEqual(env.unsubscribed, 1, 'destroy unsubscribe once');
}

if (failures === 0) {
    console.log(`OK: rotationController ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: rotationController ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
