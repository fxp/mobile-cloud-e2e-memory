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
    private String phase;
    private File timeline;

    @Override
    public void onCreate(Bundle args) {
        super.onCreate(args);
        display = Integer.parseInt(args.getString("display", "0"));
        phase = args.getString("phase", "scenario");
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
                && ((label.startsWith("contains:")
                                ? String.valueOf(n.getText()).contains(label.substring(9))
                                : label.equals(String.valueOf(n.getText())))
                        || label.equals(String.valueOf(n.getContentDescription())))
                && (!label.equals("旅途随记")
                        || "android.widget.EditText".contentEquals(n.getClassName()))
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
        long end = SystemClock.elapsedRealtime() + 70000;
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
        wait(pkg, pkg.equals(A) ? "说说这次旅行" : "下一站，去哪里？", null);
        Thread.sleep(950);
    }

    @Override
    public void onStart() {
        Bundle result = new Bundle();
        try {
            if ("voice-file".equals(phase)) {
                try (org.vosk.Model model = VoiceInput.loadModel(getTargetContext());
                        org.vosk.Recognizer recognizer = new org.vosk.Recognizer(model, 16000);
                        java.io.InputStream in =
                                new java.io.FileInputStream(
                                        new File(
                                                getTargetContext().getCacheDir(),
                                                "spoken-sample.pcm"))) {
                    StringBuilder transcript = new StringBuilder();
                    byte[] audio = new byte[4096];
                    int count;
                    while ((count = in.read(audio)) != -1)
                        if (recognizer.acceptWaveForm(audio, count))
                            transcript.append(
                                    new org.json.JSONObject(recognizer.getResult())
                                            .optString("text"));
                    transcript.append(
                            new org.json.JSONObject(recognizer.getFinalResult()).optString("text"));
                    String text = transcript.toString().replace(" ", "");
                    if (text.length() < 12)
                        throw new AssertionError("Speech sample not recognized");
                    try (FileOutputStream saved =
                            new FileOutputStream(
                                    new File(getTargetContext().getCacheDir(), "recognized.txt"))) {
                        saved.write(text.getBytes("UTF-8"));
                    }
                    result.putString("recognized", text);
                    result.putString("result", "PASS offline voice file");
                    finish(-1, result);
                    return;
                }
            }
            ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            ui.setServiceInfo(info);
            timeline = new File(getTargetContext().getCacheDir(), "travel-film.events");
            try (FileOutputStream file = new FileOutputStream(timeline)) {
                file.write(new byte[0]);
            }
            open(A);
            wait(A, "说说这次旅行", null);
            mark("start");
            AccessibilityNodeInfo editor = wait(A, "旅途随记", null);
            String journal = "今天去了杭州，沿苏堤慢慢散步，看见湖面的小船。我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。";
            Bundle input = new Bundle();
            input.putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, journal);
            if (!editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, input))
                throw new AssertionError("Editor unavailable");
            mark("typed");
            if ("microphone".equals(phase)) {
                ui.grantRuntimePermission(A, "android.permission.RECORD_AUDIO");
                input.putCharSequence(
                        AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "");
                editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, input);
                tap(A, "口述旅途");
                wait(A, "正在本机听写，讲完请点「结束口述」。", null);
                new File(getTargetContext().getCacheDir(), "microphone-ready").createNewFile();
                File playback = new File(getTargetContext().getCacheDir(), "spoken-sample.wav");
                if (playback.isFile()) {
                    android.media.MediaPlayer player = new android.media.MediaPlayer();
                    try {
                        player.setDataSource(playback.getAbsolutePath());
                        player.prepare();
                        player.start();
                        Thread.sleep(18000);
                    } finally {
                        player.release();
                    }
                } else Thread.sleep(18000);
                tap(A, "结束口述");
                wait(A, "口述已转成文字，可以修改后再整理。", null);
                String captured = String.valueOf(wait(A, "旅途随记", null).getText());
                if (captured.length() < 8)
                    throw new AssertionError(
                            "Insufficient microphone transcript, characters=" + captured.length());
                try (FileOutputStream out =
                        new FileOutputStream(
                                new File(getTargetContext().getCacheDir(), "microphone.txt"))) {
                    out.write(captured.getBytes("UTF-8"));
                }
                result.putString("recognized", captured);
                result.putString("result", "PASS microphone");
                finish(-1, result);
                return;
            }
            tap(A, "帮我写成随记");
            wait(A, "随记已整理好，可以修改后保存。", null);
            mark("composed");
            Thread.sleep(2000);
            tap(A, "保存随记");
            wait(A, "让下次旅行更懂你", null);
            mark("first-use");
            consent(A, "前往授权", "写入");
            wait(A, "随记已保存 · 下次出行会记得你的习惯", null);
            mark("written");
            tap(A, "保存随记");
            wait(A, "随记已保存 · 下次出行会记得你的习惯", null);
            mark("second-write");
            open(B);
            wait(B, "下一站，去哪里？", null);
            mark("planner");
            input.putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    "周末带父母去杭州两天，想逛西湖和博物馆，不要安排太赶，尽量减少步行。");
            if (!wait(B, "行程需求", null).performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, input))
                throw new AssertionError("Planner input unavailable");
            tap(B, "生成我的行程");
            wait(B, "按你的习惯安排这次出行", null);
            consent(B, "前往授权", "读取");
            wait(B, "参考你的出行习惯", null);
            wait(B, "分享行程", null);
            wait(B, "contains:首日最早 11:00 出发（出行偏好）", null);
            mark("recalled");
            Thread.sleep(1800);
            tap(B, "生成我的行程");
            wait(B, "分享行程", null);
            wait(B, "contains:首日最早 11:00 出发（出行偏好）", null);
            mark("second-plan");
            tap(B, "隐私与记忆权限");
            tap(KIT, "出行偏好");
            wait(KIT, "Agent A 写入 出行偏好", true);
            wait(KIT, "Agent B 读取 出行偏好", true);
            mark("grants");
            tap(KIT, "Agent B 读取 出行偏好");
            wait(KIT, "已关闭 Agent B 读取「出行偏好」", null);
            mark("revoked");
            shell("input -d " + display + " keyevent KEYCODE_BACK");
            Thread.sleep(400);
            shell("input -d " + display + " keyevent KEYCODE_BACK");
            wait(B, "出行偏好不可用，请重新设置权限。", null);
            mark("resumed-denied");
            tap(B, "生成我的行程");
            wait(B, "按你的习惯安排这次出行", null);
            mark("fresh-denied");
            tap(B, "暂时不用");
            Thread.sleep(1500);
            mark("end");
            result.putString("result", "PASS");
            finish(-1, result);
        } catch (Throwable error) {
            result.putString("result", error.getClass().getSimpleName() + " " + error.getMessage());
            finish(0, result);
        }
    }
}
