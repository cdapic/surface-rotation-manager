#!/usr/bin/env bash
# collect-state.sh —— 采集一次完整状态，供台架实验与诊断报告复用
set -uo pipefail

echo "=== 时间 ==="; date -Is
echo "=== 版本 ==="
gnome-shell --version 2>&1; uname -r
rpm -q mutter iio-sensor-proxy 2>/dev/null

echo "=== Mutter 托管 ==="
gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.freedesktop.DBus.Properties.Get \
  org.gnome.Mutter.DisplayConfig PanelOrientationManaged 2>&1

echo "=== 代理属性 ==="
gdbus call --system --dest net.hadess.SensorProxy \
  --object-path /net/hadess/SensorProxy \
  --method org.freedesktop.DBus.Properties.GetAll net.hadess.SensorProxy 2>&1

echo "=== orientation-lock ==="
gsettings get org.gnome.settings-daemon.peripherals.touchscreen orientation-lock 2>&1

echo "=== IIO 原始值 ==="
accel_dir=""
for d in /sys/bus/iio/devices/iio:device*; do
  [ -r "$d/name" ] || continue
  if [ "$(cat "$d/name" 2>/dev/null)" = "accel_3d" ]; then
    accel_dir="$d"; break
  fi
done
if [ -n "$accel_dir" ]; then
  for _ in 1 2 3; do
    echo "  $(cat "$accel_dir/in_accel_x_raw" 2>/dev/null) $(cat "$accel_dir/in_accel_y_raw" 2>/dev/null) $(cat "$accel_dir/in_accel_z_raw" 2>/dev/null)"
    sleep 1
  done
  echo "  buffer/enable=$(cat "$accel_dir/buffer/enable" 2>/dev/null)"
else
  echo "  accel_3d 未找到"
fi

echo "=== 指针设备（tablet-mode 兜底判定）==="
for e in /sys/class/input/event*; do
  n=$(cat "$e/device/name" 2>/dev/null)
  case "$n" in *"Surface Keyboard Mouse"*|*"Surface Keyboard Touchpad"*) echo "  $n";; esac
done

echo "=== 认领失败 ==="
journalctl -b --no-pager _COMM=gnome-shell 2>/dev/null | grep "Failed to claim accelerometer" | tail -5
echo "  count=$(journalctl -b --no-pager _COMM=gnome-shell 2>/dev/null | grep -c 'Failed to claim accelerometer')"
