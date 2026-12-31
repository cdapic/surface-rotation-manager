// 纯逻辑 + 注入式测试：gjs -m tests/touchpadProbe.test.js
import {
    TouchpadProbe,
    buildTouchpadFixCommand,
    classifyTouchpadDescriptor,
} from '../lib/probes/touchpadProbe.js';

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

function makeDescriptor({inputMode = 0x52, latency = 0x60, surface = 0x57, button = 0x58} = {}) {
    const bytes = new Uint8Array(614);
    bytes[530] = latency;
    bytes[578] = inputMode;
    bytes[597] = surface;
    bytes[599] = button;
    return bytes;
}

const HID_ID = '0003:045E:09B5.000F';
const DESCRIPTOR_PATH = `/sys/bus/hid/devices/${HID_ID}/report_descriptor`;

// classifyTouchpadDescriptor 边界
{
    assertEqual(classifyTouchpadDescriptor(makeDescriptor()).state, 'ok', 'ok state');
    assertEqual(
        classifyTouchpadDescriptor(makeDescriptor({latency: 0x00, surface: 0x00, button: 0x00})).state,
        'ok', 'ok ignores 530/597/599 masked');
    assertEqual(classifyTouchpadDescriptor(makeDescriptor({inputMode: 0x00})).state, 'degraded', 'degraded input mode zero');
    assertEqual(classifyTouchpadDescriptor(makeDescriptor({inputMode: 0x41})).state, 'unknown', 'unknown input mode byte');
    assertEqual(classifyTouchpadDescriptor(new Uint8Array(613)).state, 'unknown', 'unknown wrong size');
    assertEqual(classifyTouchpadDescriptor(null).state, 'unknown', 'unknown null');
}

// 修复命令文本：单行、按 hidId 代入、先移除 BPF 再重绑驱动
{
    const cmd = buildTouchpadFixCommand(HID_ID);
    assertEqual(cmd.includes('\n'), false, 'command single line');
    assertEqual(
        cmd,
        `sudo udev-hid-bpf remove /sys/bus/hid/devices/${HID_ID} && sudo sh -c 'echo ${HID_ID} > /sys/bus/hid/drivers/hid-multitouch/unbind; sleep 1; echo ${HID_ID} > /sys/bus/hid/drivers/hid-multitouch/bind'`,
        'command exact');
    const other = buildTouchpadFixCommand('0003:045E:09B5.0010');
    assert(other.includes('/devices/0003:045E:09B5.0010 '), 'command substitutes hidId');
}

// probe: ok
{
    let readCount = 0;
    const probe = new TouchpadProbe({
        listDescriptorPaths: () => [DESCRIPTOR_PATH],
        readDescriptor: async path => {
            readCount++;
            assertEqual(path, DESCRIPTOR_PATH, 'ok read path');
            return makeDescriptor();
        },
    });
    const r = await probe.probe();
    assertEqual(r.state, 'ok', 'probe ok state');
    assertEqual(r.hidId, HID_ID, 'probe ok hidId');
    assertEqual(r.command, null, 'probe ok no command');
    assertEqual(readCount, 1, 'probe ok read once');
}

// probe: degraded（原始描述符含 7/16 也被屏蔽的常见场景）
{
    const probe = new TouchpadProbe({
        listDescriptorPaths: async () => [DESCRIPTOR_PATH],
        readDescriptor: async () => makeDescriptor({inputMode: 0x00, latency: 0x00, surface: 0x00, button: 0x00}),
    });
    const r = await probe.probe();
    assertEqual(r.state, 'degraded', 'probe degraded state');
    assertEqual(r.hidId, HID_ID, 'probe degraded hidId');
    assertEqual(r.command, buildTouchpadFixCommand(HID_ID), 'probe degraded command');
}

// probe: absent（无设备 / 仅非 614 字节接口 / 读取失败）
{
    const noDevices = new TouchpadProbe({
        listDescriptorPaths: () => [],
        readDescriptor: async () => makeDescriptor(),
    });
    const r1 = await noDevices.probe();
    assertEqual(r1.state, 'absent', 'probe absent no devices');
    assertEqual(r1.hidId, null, 'probe absent hidId');
    assertEqual(r1.command, null, 'probe absent command');

    const keyboardOnly = new TouchpadProbe({
        listDescriptorPaths: () => ['/sys/bus/hid/devices/0003:045E:09B5.000C/report_descriptor'],
        readDescriptor: async () => new Uint8Array(77),
    });
    assertEqual((await keyboardOnly.probe()).state, 'absent', 'probe absent non-614');

    const readFails = new TouchpadProbe({
        listDescriptorPaths: () => [DESCRIPTOR_PATH],
        readDescriptor: async () => {
            throw new Error('EACCES');
        },
    });
    assertEqual((await readFails.probe()).state, 'absent', 'probe absent read error');
}

// probe: 多接口时取 614 字节的触摸板接口；未知字节归 unknown
{
    let touched = [];
    const multi = new TouchpadProbe({
        listDescriptorPaths: () => [
            '/sys/bus/hid/devices/0003:045E:09B5.000C/report_descriptor',
            DESCRIPTOR_PATH,
        ],
        readDescriptor: async path => {
            touched.push(path);
            return path === DESCRIPTOR_PATH ? makeDescriptor() : new Uint8Array(77);
        },
    });
    const r = await multi.probe();
    assertEqual(r.state, 'ok', 'probe multi picks 614');
    assertEqual(r.hidId, HID_ID, 'probe multi hidId');
    assertEqual(touched.length, 2, 'probe multi reads both');

    const unknown = new TouchpadProbe({
        listDescriptorPaths: () => [DESCRIPTOR_PATH],
        readDescriptor: async () => makeDescriptor({inputMode: 0x41}),
    });
    const ru = await unknown.probe();
    assertEqual(ru.state, 'unknown', 'probe unknown state');
    assertEqual(ru.hidId, HID_ID, 'probe unknown hidId');
    assertEqual(ru.command, null, 'probe unknown command');
}

if (failures === 0) {
    console.log(`OK: touchpadProbe ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: touchpadProbe ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
