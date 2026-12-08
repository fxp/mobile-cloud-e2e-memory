package com.fxp.memorykit;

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
import java.nio.file.Files;
import java.util.List;
import org.json.JSONObject;

/**
 * UI integration with a loopback-only synthetic SMS/model fixture, never a production OTP bypass.
 */
final class OnboardingFlow {
  private final Instrumentation test;
  private final UiAutomation ui;
  private final int display;
  private final String kit, a, b;
  private final JSONObject fixture;
  private final File timeline;
  private String stage = "start";

  OnboardingFlow(Instrumentation test, Bundle args) throws Exception {
    this.test = test;
    display = Integer.parseInt(args.getString("display", "0"));
    kit = test.getTargetContext().getPackageName();
    if (!kit.endsWith(".localtest")
        || !test.getTargetContext()
            .getString(R.string.service_origin)
            .equals("http://127.0.0.1:19794"))
      throw new AssertionError("Fixture APK/loopback endpoint required");
    a = test.getTargetContext().getString(R.string.writer_package);
    b = test.getTargetContext().getString(R.string.planner_package);
    ui = test.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
    AccessibilityServiceInfo info = ui.getServiceInfo();
    info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
    ui.setServiceInfo(info);
    File config = new File(test.getTargetContext().getCacheDir(), "phone-fixture.json");
    fixture = new JSONObject(new String(Files.readAllBytes(config.toPath()), "UTF-8"));
    if (!fixture.getString("control").equals("http://127.0.0.1:19794"))
      throw new AssertionError("Invalid fixture control origin");
    timeline = new File(test.getTargetContext().getCacheDir(), "onboarding.events");
    try (FileOutputStream out = new FileOutputStream(timeline)) {
      out.write(new byte[0]);
    }
  }

  private void shell(String command) throws Exception {
    try (ParcelFileDescriptor.AutoCloseInputStream in =
        new ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command))) {
      while (in.read() != -1) {}
    }
  }

  private void open(String pkg) throws Exception {
    shell(
        "am start -W --display "
            + display
            + " --activity-clear-top --activity-single-top -n "
            + pkg
            + "/"
            + (pkg.equals(kit)
                ? "com.fxp.memorykit.MainActivity"
                : "com.fxp.memorykit.travel.TravelActivity"));
  }

  private AccessibilityNodeInfo seek(AccessibilityNodeInfo n, String pkg, String label) {
    if (n == null) return null;
    String text = String.valueOf(n.getText());
    if (pkg.contentEquals(n.getPackageName() == null ? "" : n.getPackageName())
        && n.isEnabled()
        && (!(label.equals("手机号")
                || label.equals("短信验证码")
                || label.equals("旅途随记")
                || label.equals("行程需求"))
            || n.isEditable())
        && (label.equals(String.valueOf(n.getContentDescription()))
            || (label.startsWith("contains:")
                ? text.contains(label.substring(9))
                : label.equals(text)))) return n;
    for (int i = 0; i < n.getChildCount(); i++) {
      AccessibilityNodeInfo found = seek(n.getChild(i), pkg, label);
      if (found != null) return found;
    }
    return null;
  }

  private AccessibilityNodeInfo find(String pkg, String label) {
    if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache();
    List<AccessibilityWindowInfo> windows = ui.getWindowsOnAllDisplays().get(display);
    if (windows == null) return null;
    for (AccessibilityWindowInfo w : windows) {
      AccessibilityNodeInfo found = seek(w.getRoot(), pkg, label);
      if (found != null) return found;
    }
    return null;
  }

  private AccessibilityNodeInfo waitFor(String pkg, String label) throws Exception {
    long end = SystemClock.elapsedRealtime() + 35000;
    while (SystemClock.elapsedRealtime() < end) {
      AccessibilityNodeInfo found = find(pkg, label);
      if (found != null) return found;
      Thread.sleep(100);
    }
    StringBuilder snapshot = new StringBuilder();
    List<AccessibilityWindowInfo> windows = ui.getWindowsOnAllDisplays().get(display);
    if (windows != null)
      for (AccessibilityWindowInfo window : windows) describe(window.getRoot(), snapshot);
    Files.write(
        new File(test.getTargetContext().getCacheDir(), "onboarding-failure.txt").toPath(),
        snapshot.toString().getBytes("UTF-8"));
    throw new AssertionError("Missing control at " + stage + ": " + label);
  }

  private void describe(AccessibilityNodeInfo node, StringBuilder out) {
    if (node == null) return;
    String pkg = String.valueOf(node.getPackageName());
    if (pkg.equals(kit) || pkg.equals(a) || pkg.equals(b))
      out.append(pkg)
          .append(" enabled=")
          .append(node.isEnabled())
          .append(" text=")
          .append(node.getText())
          .append("\n");
    for (int i = 0; i < node.getChildCount(); i++) describe(node.getChild(i), out);
  }

  private void tap(String pkg, String label) throws Exception {
    AccessibilityNodeInfo node = waitFor(pkg, label);
    node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId());
    while (node != null && !node.isClickable()) node = node.getParent();
    if (node == null || !node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
      throw new AssertionError("Unavailable control at " + stage);
    Thread.sleep(250);
  }

  private void fill(String pkg, String label, String value) throws Exception {
    AccessibilityNodeInfo node = waitFor(pkg, label);
    Bundle data = new Bundle();
    data.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
    if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, data))
      throw new AssertionError("Input unavailable at " + stage);
  }

  private void mark(String step) throws Exception {
    stage = step;
    try (FileOutputStream out = new FileOutputStream(timeline, true)) {
      out.write((SystemClock.elapsedRealtime() + " " + step + "\n").getBytes("UTF-8"));
    }
    Thread.sleep(600);
  }

  private String code(String phone) throws Exception {
    java.net.HttpURLConnection c =
        (java.net.HttpURLConnection)
            new java.net.URL("http://127.0.0.1:19794/__fixture/code").openConnection();
    try {
      c.setConnectTimeout(3000);
      c.setReadTimeout(3000);
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "application/json");
      c.setRequestProperty("X-Fixture-Capability", fixture.getString("capability"));
      try (java.io.OutputStream out = c.getOutputStream()) {
        out.write(new JSONObject().put("phone", phone).toString().getBytes("UTF-8"));
      }
      try (java.io.InputStream in = c.getInputStream();
          java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
        byte[] bytes = new byte[256];
        int count;
        while ((count = in.read(bytes)) != -1) out.write(bytes, 0, count);
        String value = new JSONObject(out.toString("UTF-8")).getString("code");
        if (!value.matches("[0-9]{6}")) throw new AssertionError("Fixture SMS not dispatched");
        return value;
      }
    } finally {
      c.disconnect();
    }
  }

  private void phoneLogin(String phone, boolean wrongFirst) throws Exception {
    fill(kit, "手机号", phone);
    tap(kit, "获取验证码");
    waitFor(kit, "验证码已发送，请在五分钟内登录。");
    String code = code(phone);
    if (wrongFirst) {
      fill(kit, "短信验证码", code.equals("000000") ? "000001" : "000000");
      tap(kit, "登录");
      waitFor(kit, "验证码不正确、已使用或已过期，请重试。");
      mark("wrong-code-denied");
    }
    fill(kit, "短信验证码", code);
    tap(kit, "登录");
  }

  private void connect(String name, String op) throws Exception {
    waitFor(kit, "连接" + name);
    mark(name.equals("游记手帐") ? "writer-consent" : "planner-consent");
    AccessibilityNodeInfo box = waitFor(kit, op + "出行偏好");
    if (box.isChecked()) throw new AssertionError("Consent preselected");
    tap(kit, op + "出行偏好");
    tap(kit, "允许并连接");
  }

  void run() throws Exception {
    open(a);
    waitFor(a, "说说这次旅行");
    mark("start");
    fill(a, "旅途随记", "今天去了杭州。我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。");
    tap(a, "帮我写成随记");
    waitFor(kit, "登录后继续授权");
    mark("phone-login");
    phoneLogin("13800000001", true);
    connect("游记手帐", "写入");
    waitFor(a, "随记已整理好，可以修改后保存。");
    mark("writer-enrolled");
    tap(a, "保存随记");
    waitFor(a, "随记已保存 · 下次出行会记得你的习惯");
    tap(a, "保存随记");
    waitFor(a, "随记已保存 · 下次出行会记得你的习惯");
    mark("two-writes");
    open(b);
    fill(b, "行程需求", "周末带父母去杭州两天，尽量减少步行。");
    tap(b, "生成我的行程");
    connect("周末路书", "读取");
    waitFor(b, "参考你的出行习惯");
    waitFor(b, "contains:首日最早 11:00 出发");
    mark("first-recall");
    tap(b, "生成我的行程");
    waitFor(b, "分享行程");
    waitFor(b, "contains:首日最早 11:00 出发");
    mark("new-session-recall");
    tap(b, "隐私与记忆权限");
    tap(kit, "出行偏好");
    tap(kit, "Agent B 读取 出行偏好");
    waitFor(kit, "已关闭 Agent B 读取「出行偏好」");
    mark("grant-revoked");
    shell("input -d " + display + " keyevent KEYCODE_BACK");
    shell("input -d " + display + " keyevent KEYCODE_BACK");
    waitFor(b, "出行偏好不可用，请重新设置权限。");
    mark("old-session-denied");
    tap(b, "生成我的行程");
    waitFor(b, "按你的习惯安排这次出行");
    tap(b, "暂时不用");
    mark("fresh-session-denied");
    open(kit);
    tap(kit, "更多");
    tap(kit, "退出登录");
    waitFor(kit, "登录 MemoryKit");
    phoneLogin("13800000002", false);
    waitFor(kit, "我的记忆授权");
    mark("second-user-empty");
    open(b);
    long end = SystemClock.elapsedRealtime() + 3000;
    while (SystemClock.elapsedRealtime() < end && find(b, "连接 MemoryKit") == null)
      Thread.sleep(100);
    if (find(b, "连接 MemoryKit") == null) {
      fill(b, "行程需求", "杭州两天，安排轻松些。");
      tap(b, "生成我的行程");
    }
    tap(b, "连接 MemoryKit");
    connect("周末路书", "读取");
    waitFor(b, "已连接当前账号，可以开始新的随记或行程。");
    fill(b, "行程需求", "杭州两天，安排轻松些。");
    tap(b, "生成我的行程");
    waitFor(b, "分享行程");
    waitFor(b, "contains:首日最早 09:00 出发");
    if (find(b, "参考你的出行习惯") != null) throw new AssertionError("Another user's preference leaked");
    mark("tenant-isolation");
    tap(b, "隐私与记忆权限");
    tap(kit, "更多");
    tap(kit, "我的设备");
    waitFor(kit, "已安全登记");
    mark("device-listed");
    tap(kit, "移除设备");
    tap(kit, "移除");
    waitFor(kit, "此设备已移除，请重新验证手机号。");
    mark("device-removed");
    open(b);
    // The long itinerary/input page can keep its status below the viewport.
    shell("input -d " + display + " swipe 450 1400 450 350 400");
    waitFor(b, "请重新连接 MemoryKit，再继续使用。");
    mark("device-agent-denied");
    mark("end");
  }
}
