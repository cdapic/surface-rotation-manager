#!/usr/bin/env python3
"""只读采集四层旋转相关状态，输出 JSON（单次或持续记录到 JSONL）。

用途：T 系列台架实验取证、诊断。不写系统状态，不认领传感器。
"""
import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
from datetime import datetime

HOME = os.path.expanduser('~')
DEFAULT_TOUCHLOG = os.environ.get('SRM_TOUCHLOG', os.path.join(HOME, '.local', 'state', 'srm', 'touchmode-watch.log'))
DISPLAY_CONFIG_ARGS = [
    'gdbus', 'call', '--session',
    '--dest', 'org.gnome.Mutter.DisplayConfig',
    '--object-path', '/org/gnome/Mutter/DisplayConfig',
    '--method', 'org.gnome.Mutter.DisplayConfig.GetCurrentState',
]


def run(cmd, timeout=3):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


def parse_bool(s):
    if s is None:
        return None
    m = re.search(r'<?(true|false)>?', s)
    if not m:
        return None
    return m.group(1) == 'true'


def read_touch_mode(path):
    try:
        with open(path, 'rb') as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 32768))
            tail = f.read().decode('utf-8', errors='replace')
    except OSError:
        return None
    matches = re.findall(r'touch-mode=(true|false)', tail)
    if not matches:
        return None
    return matches[-1] == 'true'


def get_managed():
    out = run([
        'gdbus', 'call', '--session',
        '--dest', 'org.gnome.Mutter.DisplayConfig',
        '--object-path', '/org/gnome/Mutter/DisplayConfig',
        '--method', 'org.freedesktop.DBus.Properties.Get',
        'org.gnome.Mutter.DisplayConfig', 'PanelOrientationManaged',
    ])
    return parse_bool(out)


def get_sensor_props():
    out = run([
        'gdbus', 'call', '--system',
        '--dest', 'net.hadess.SensorProxy',
        '--object-path', '/net/hadess/SensorProxy',
        '--method', 'org.freedesktop.DBus.Properties.GetAll',
        'net.hadess.SensorProxy',
    ], timeout=5)
    orientation = tilt = has_accel = None
    if out:
        m = re.search(r"'AccelerometerOrientation': <'([^']+)'>", out)
        if m:
            orientation = m.group(1)
        m = re.search(r"'AccelerometerTilt': <'([^']+)'>", out)
        if m:
            tilt = m.group(1)
        m = re.search(r"'HasAccelerometer': <(true|false)>", out)
        if m:
            has_accel = m.group(1) == 'true'
    return has_accel, orientation, tilt


def get_orientation_lock():
    out = run([
        'gsettings', 'get',
        'org.gnome.settings-daemon.peripherals.touchscreen',
        'orientation-lock',
    ])
    return parse_bool(out)


def get_transform():
    out = run(DISPLAY_CONFIG_ARGS, timeout=5)
    if not out:
        return None
    m = re.search(r'\]\s*,\s*\[\(\s*0,\s*0,\s*[\d.]+,\s*(?:uint32\s+)?(\d+),', out)
    return int(m.group(1)) if m else None


def get_pointer_devices():
    names = []
    try:
        entries = os.listdir('/sys/class/input')
    except OSError:
        return None
    for e in sorted(entries):
        if not e.startswith('event'):
            continue
        try:
            with open(f'/sys/class/input/{e}/device/name') as f:
                name = f.read().strip()
        except OSError:
            continue
        if 'Surface Keyboard Mouse' in name or 'Surface Keyboard Touchpad' in name:
            names.append(name)
    return names


def get_claim_fail_count():
    out = run([
        'journalctl', '-b', '--no-pager', '_COMM=gnome-shell',
    ], timeout=5)
    if out is None:
        return None
    return len(re.findall(r'Failed to claim accelerometer', out))


def get_accel_buffer_enabled():
    base = '/sys/bus/iio/devices'
    try:
        for d in sorted(os.listdir(base)):
            if not d.startswith('iio:device'):
                continue
            p = os.path.join(base, d)
            try:
                with open(os.path.join(p, 'name')) as f:
                    if f.read().strip() != 'accel_3d':
                        continue
                with open(os.path.join(p, 'buffer/enable')) as f:
                    return f.read().strip()
            except OSError:
                continue
    except OSError:
        pass
    return None


def get_accel_raw():
    base = '/sys/bus/iio/devices'
    try:
        for d in sorted(os.listdir(base)):
            if not d.startswith('iio:device'):
                continue
            p = os.path.join(base, d)
            try:
                with open(os.path.join(p, 'name')) as f:
                    if f.read().strip() != 'accel_3d':
                        continue
                vals = {'device': d}
                for key, fname in (('x', 'in_accel_x_raw'), ('y', 'in_accel_y_raw'), ('z', 'in_accel_z_raw')):
                    try:
                        with open(os.path.join(p, fname)) as f:
                            vals[key] = int(f.read().strip())
                    except (OSError, ValueError):
                        vals[key] = None
                return vals
            except OSError:
                continue
    except OSError:
        pass
    return None


def snapshot(touchlog):
    has_accel, orientation, tilt = get_sensor_props()
    return {
        'ts': datetime.now().astimezone().isoformat(timespec='milliseconds'),
        'touch_mode': read_touch_mode(touchlog),
        'panel_orientation_managed': get_managed(),
        'has_accelerometer': has_accel,
        'orientation': orientation,
        'tilt': tilt,
        'orientation_lock': get_orientation_lock(),
        'transform': get_transform(),
        'pointer_devices': get_pointer_devices(),
        'claim_fail_count': get_claim_fail_count(),
        'accel_buffer_enabled': get_accel_buffer_enabled(),
        'accel_raw': get_accel_raw(),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--watch', action='store_true')
    ap.add_argument('--interval', type=float, default=1.0)
    ap.add_argument('--duration', type=float, default=0.0, help='秒；0 为持续到 SIGTERM')
    ap.add_argument('--out', help='JSONL 输出路径（watch 模式）')
    ap.add_argument('--touchlog', default=DEFAULT_TOUCHLOG)
    args = ap.parse_args()

    stop = False

    def on_sig(_sig, _frame):
        nonlocal stop
        stop = True

    if not args.watch:
        print(json.dumps(snapshot(args.touchlog), ensure_ascii=False))
        return

    signal.signal(signal.SIGTERM, on_sig)
    signal.signal(signal.SIGINT, on_sig)
    out = open(args.out, 'a', buffering=1) if args.out else sys.stdout
    start = time.monotonic()
    while not stop:
        line = json.dumps(snapshot(args.touchlog), ensure_ascii=False)
        out.write(line + '\n')
        out.flush()
        if args.duration and time.monotonic() - start >= args.duration:
            break
        time.sleep(args.interval)
    if args.out:
        out.close()


if __name__ == '__main__':
    main()
