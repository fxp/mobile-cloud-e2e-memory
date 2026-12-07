package com.fxp.memorykit.travel;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.io.File;
import java.io.FileOutputStream;
import java.util.List;

// Device-only scenario test. Operate genuine accessible controls on the chosen display.
public final class TravelFlow extends Instrumentation {
    private static final String A = "com.fxp.memorykit.travel.journal",
            B = "com.fxp.memorykit.travel.weekend",
            KIT = "com.fxp.memorykit";
    private UiAutomation ui;
    private int display;
    private String stage;
    private File timeline;

    @Override
    public void onCreate(Bundle args) {
        super.onCreate(args);
        display = Integer.parseInt(args.getString("display", "0"));
        start();
    }

    private void mark(String value) throws Exception {
        stage = value;
        try (FileOutputStream out = new FileOutputStream(timeline, true)) {
            out.write((SystemClock.elapsedRealtime() + " " + value + "\n").getBytes("UTF-8"));
        }
        Thread.sleep(800);
    }

    private void shell(String command) throws Exception {
        ParcelFileDescriptor fd = ui.executeShellCommand(command);
        try (ParcelFileDescriptor.AutoCloseInputStream s =
                new ParcelFileDescriptor.AutoCloseInputStream(fd)) {
            while (s.read() != -1) {}
        }
    }

    private void open(String pkg) throws Exception {
        String cls =
                pkg.equals(KIT)
                        ? "com.fxp.memorykit.MainActivity"
                        : "com.fxp.memorykit.travel.TravelActivity";
        shell("am start -W --display " + display + " -n " + pkg + "/" + cls);
    }

    private AccessibilityNodeInfo seek(
            AccessibilityNodeInfo n, String pkg, String label, Boolean checked) {
        if (n == null) return null;
        if (pkg.contentEquals(n.getPackageName() == null ? "" : n.getPackageName())
                && (label.equals(String.valueOf(n.getText()))
                        || label.equals(String.valueOf(n.getContentDescription())))
                && n.isEnabled()
                && (checked == null || n.isChecked() == checked)) return n;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo result = seek(n.getChild(i), pkg, label, checked);
            if (result != null) return result;
        }
        return null;
    }

    private AccessibilityNodeInfo find(String pkg, String label, Boolean checked) {
        List<AccessibilityWindowInfo> windows = ui.getWindowsOnAllDisplays().get(display);
        if (windows == null) return null;
        for (AccessibilityWindowInfo w : windows) {
            AccessibilityNodeInfo n = seek(w.getRoot(), pkg, label, checked);
            if (n != null) return n;
        }
        return null;
    }

    private AccessibilityNodeInfo wait(String pkg, String label, Boolean checked) throws Exception {
        long end = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < end) {
            AccessibilityNodeInfo x = find(pkg, label, checked);
            if (x != null) return x;
            if (KIT.equals(pkg) && !label.equals("重新获取权限")) {
                AccessibilityNodeInfo retry = find(KIT, "重新获取权限", null);
                if (retry != null) {
                    retry.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    Thread.sleep(900);
                }
            }
            Thread.sleep(180);
        }
        throw new AssertionError("Control unavailable at " + stage + ": " + label);
    }

    private void tap(String pkg, String label) throws Exception {
        AccessibilityNodeInfo n = wait(pkg, label, null);
        n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId());
        while (n != null && !n.isClickable()) n = n.getParent();
        if (n == null || !n.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            throw new AssertionError("Control did not activate: " + label);
        Thread.sleep(360);
    }

    private void consent(String pkg, String label, String op) throws Exception {
        tap(pkg, label);
        long until = SystemClock.elapsedRealtime() + 35000;
        boolean retried = false;
        while (SystemClock.elapsedRealtime() < until && find(KIT, op + "出行偏好", false) == null) {
            if (!retried && find(pkg, "连接失败，请检查网络或设备登记后再试。", null) != null) {
                Thread.sleep(1800);
                tap(pkg, label);
                retried = true;
            }
            AccessibilityNodeInfo retry = find(KIT, "重新获取权限", null);
            if (retry != null) retry.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            Thread.sleep(240);
        }
        wait(KIT, op + "出行偏好", false);
        mark(pkg.equals(A) ? "a-consent" : "b-consent");
        Thread.sleep(950);
        tap(KIT, op + "出行偏好");
        wait(KIT, op + "出行偏好", true);
        mark(pkg.equals(A) ? "a-selected" : "b-selected");
        Thread.sleep(1100);
        tap(KIT, "允许所选权限");
        wait(pkg, "已获准" + op + "出行偏好", null);
        Thread.sleep(950);
    }

    @Override
    public void onStart() {
        Bundle result = new Bundle();
        try {
            ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            ui.setServiceInfo(info);
            timeline = new File(getTargetContext().getCacheDir(), "travel-film.events");
            try (FileOutputStream file = new FileOutputStream(timeline)) {
                file.write(new byte[0]);
            }
            open(A);
            wait(A, "我的出行偏好", null);
            mark("start");
            Thread.sleep(1700);
            tap(A, "十一点");
            wait(A, "出行优先坐高铁，选靠窗座，上午十一点以后出发。", null);
            mark("preference");
            tap(A, "保存到 MemoryKit");
            wait(A, "尚无写入权限，请先授权。", null);
            mark("a-denied");
            consent(A, "授权写入出行偏好", "写入");
            tap(A, "保存到 MemoryKit");
            wait(A, "已存入 MemoryKit · 出行偏好", null);
            mark("written");
            Thread.sleep(2500);
            open(B);
            wait(B, "周末一日游", null);
            mark("planner");
            Thread.sleep(1600);
            tap(B, "新建行程并规划");
            wait(B, "无法读取出行偏好。请在 MemoryKit 中授权后再规划。", null);
            mark("b-denied");
            consent(B, "授权读取出行偏好", "读取");
            tap(B, "新建行程并规划");
            wait(B, "出行优先坐高铁，选靠窗座，上午十一点以后出发。", null);
            wait(B, "杭州 · 一日路线", null);
            wait(B, "出行偏好来自 MemoryKit", null);
            mark("recalled");
            Thread.sleep(3500);
            tap(B, "管理 MemoryKit 授权");
            tap(KIT, "出行偏好");
            wait(KIT, "Agent A 写入 出行偏好", true);
            wait(KIT, "Agent B 读取 出行偏好", true);
            mark("grants");
            Thread.sleep(1300);
            tap(KIT, "Agent B 读取 出行偏好");
            wait(KIT, "已关闭 Agent B 读取「出行偏好」", null);
            wait(KIT, "Agent B 读取 出行偏好", false);
            mark("revoked");
            Thread.sleep(1500);
            shell("input -d " + display + " keyevent KEYCODE_BACK");
            Thread.sleep(600);
            shell("input -d " + display + " keyevent KEYCODE_BACK");
            wait(B, "无法读取出行偏好。请在 MemoryKit 中授权后再规划。", null);
            mark("resumed-denied");
            tap(B, "新建行程并规划");
            wait(B, "无法读取出行偏好。请在 MemoryKit 中授权后再规划。", null);
            mark("fresh-denied");
            Thread.sleep(2300);
            mark("end");
            result.putString("result", "PASS");
            finish(-1, result);
        } catch (Throwable error) {
            result.putString("result", error.getClass().getSimpleName() + " " + error.getMessage());
            finish(0, result);
        }
    }
}
