package com.fxp.memorykit;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.TextView;

import com.fxp.memorykit.client.MemoryKit;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Operates only this app's views. No keyboard injection or credentials in instrumentation
 * arguments.
 */
public final class AccountSmoke extends Instrumentation {
    private Activity activity;
    private String phase;
    private Bundle arguments;

    @Override
    public void onCreate(Bundle args) {
        super.onCreate(args);
        arguments = args;
        phase = args.getString("phase");
        start();
    }

    private View find(View v, String label) {
        if (label.equals(v.getContentDescription())) return v;
        if (v instanceof TextView
                && !(v instanceof EditText)
                && label.contentEquals(((TextView) v).getText())) return v;
        if (v instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) v;
            for (int i = 0; i < group.getChildCount(); i++) {
                View child = find(group.getChildAt(i), label);
                if (child != null) return child;
            }
        }
        return null;
    }

    private View waitFor(String label) throws Exception {
        long end = android.os.SystemClock.elapsedRealtime() + 20000;
        AtomicReference<View> view = new AtomicReference<>();
        while (android.os.SystemClock.elapsedRealtime() < end) {
            runOnMainSync(() -> view.set(find(activity.getWindow().getDecorView(), label)));
            if (view.get() != null) return view.get();
            Thread.sleep(100);
        }
        throw new AssertionError("Missing control: " + label);
    }

    private void submit(String user, String pass) throws Exception {
        runOnMainSync(
                () -> {
                    View account = find(activity.getWindow().getDecorView(), "使用已有账号");
                    if (account != null) account.performClick();
                });
        waitFor("用户名");
        View submit = waitFor("登录");
        runOnMainSync(
                () -> {
                    ((EditText) activity.findViewById(R.id.owner_username)).setText(user);
                    ((EditText) activity.findViewById(R.id.owner_password)).setText(pass);
                    submit.performClick();
                });
    }

    private void capture(String name) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        int[] result = {-1};
        View view = activity.getWindow().getDecorView();
        Bitmap bitmap =
                Bitmap.createBitmap(view.getWidth(), view.getHeight(), Bitmap.Config.ARGB_8888);
        PixelCopy.request(
                activity.getWindow(),
                bitmap,
                code -> {
                    result[0] = code;
                    done.countDown();
                },
                new Handler(Looper.getMainLooper()));
        if (!done.await(3, TimeUnit.SECONDS) || result[0] != PixelCopy.SUCCESS)
            throw new AssertionError("Window capture failed");
        try (FileOutputStream out =
                new FileOutputStream(new File(getTargetContext().getCacheDir(), name))) {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
        } finally {
            bitmap.recycle();
        }
    }

    private boolean cableAttached() {
        Intent usb =
                getTargetContext()
                        .registerReceiver(
                                null,
                                new android.content.IntentFilter(
                                        "android.hardware.usb.action.USB_STATE"));
        Intent power =
                getTargetContext()
                        .registerReceiver(
                                null,
                                new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (usb == null
                || !usb.hasExtra("connected")
                || power == null
                || !power.hasExtra(android.os.BatteryManager.EXTRA_PLUGGED))
            throw new AssertionError("Unknown USB state");
        int plugged = power.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, -1);
        return usb.getBooleanExtra("connected", true)
                || (plugged != 0 && plugged != android.os.BatteryManager.BATTERY_PLUGGED_WIRELESS);
    }

    private void approve(String id, String agent, String operation, String screenshot)
            throws Exception {
        activity =
                startActivitySync(
                        MemoryKit.authorizationIntent(id)
                                .setClass(getTargetContext(), ConsentActivity.class)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        waitFor(agent);
        android.widget.CheckBox box = (android.widget.CheckBox) waitFor(operation + "出行偏好");
        if (box.isChecked() || !box.isEnabled())
            throw new AssertionError("Unexpected permission state");
        runOnMainSync(box::performClick);
        View allow = waitFor("允许所选权限");
        if (!allow.isEnabled()) throw new AssertionError("Approval unavailable");
        waitForIdleSync();
        Thread.sleep(200);
        capture(screenshot);
        runOnMainSync(allow::performClick);
        long end = android.os.SystemClock.elapsedRealtime() + 12000;
        while (!activity.isFinishing() && android.os.SystemClock.elapsedRealtime() < end)
            Thread.sleep(100);
        if (!activity.isFinishing()) throw new AssertionError("Approval did not finish");
    }

    private void clickLabel(String label) throws Exception {
        View found = waitFor(label);
        java.util.concurrent.atomic.AtomicBoolean clicked =
                new java.util.concurrent.atomic.AtomicBoolean();
        runOnMainSync(
                () -> {
                    View target = found;
                    while (!target.isClickable() && target.getParent() instanceof View)
                        target = (View) target.getParent();
                    if (target.isEnabled() && target.isClickable()) {
                        target.performClick();
                        clicked.set(true);
                    }
                });
        if (!clicked.get()) throw new AssertionError("Unavailable control: " + label);
    }

    private void ownerPanel(String step) throws Exception {
        activity =
                startActivitySync(
                        new Intent(getTargetContext(), MainActivity.class)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        waitFor("记忆类别");
        if (step.equals("audit")) {
            clickLabel("活动记录");
            waitFor("Agent B · 查询记忆");
            capture("audit.png");
            return;
        }
        clickLabel("出行偏好");
        boolean clean = step.equals("clean");
        for (String agent : new String[] {"Agent A", "Agent B"}) {
            for (String op : new String[] {"读取", "写入"}) {
                String label = agent + " " + op + " 出行偏好";
                android.widget.Switch control = (android.widget.Switch) waitFor(label);
                boolean selected =
                        !clean
                                && ((agent.equals("Agent A") && op.equals("写入"))
                                        || (agent.equals("Agent B") && op.equals("读取")));
                if (!control.isEnabled() || control.isChecked() != selected)
                    throw new AssertionError("Wrong state: " + label);
            }
        }
        if (step.equals("revoke")) {
            clickLabel("Agent B 读取 出行偏好");
            waitFor("已关闭 Agent B 读取「出行偏好」");
            android.widget.Switch read = (android.widget.Switch) waitFor("Agent B 读取 出行偏好");
            if (read.isChecked() || !read.isEnabled())
                throw new AssertionError("Revoke did not persist");
        }
        capture(step + ".png");
    }

    private void directConsent(JSONObject data, boolean unplugged) throws Exception {
        if (data.has("deviceProxyPort")) throw new AssertionError("Direct test cannot use a proxy");
        if (unplugged) {
            if (!cableAttached()) throw new AssertionError("Connect USB before arming");
            Files.createFile(new File(getTargetContext().getCacheDir(), "unplug-armed").toPath());
            long end = android.os.SystemClock.elapsedRealtime() + 245000;
            while (cableAttached() && android.os.SystemClock.elapsedRealtime() < end)
                Thread.sleep(250);
            if (cableAttached()) throw new AssertionError("Still on USB");
        }
        approve(data.getString("writer"), "Agent A · agent-a", "写入", "direct-write.png");
        if (unplugged && cableAttached()) throw new AssertionError("USB reconnected");
        approve(data.getString("reader"), "Agent B · agent-b", "读取", "direct-read.png");
    }

    @Override
    public void onStart() {
        Bundle report = new Bundle();
        try {
            if ("self-service-fixture".equals(phase)) {
                new OnboardingFlow(this, arguments).run();
                report.putString(
                        "result",
                        "PASS isolated fixture: synthetic SMS/model, native self-enrollment,"
                            + " sharing and revoke");
                finish(Activity.RESULT_OK, report);
                return;
            }
            if ("transport".equals(phase)) {
                String origin = getTargetContext().getString(R.string.service_origin);
                javax.net.ssl.HttpsURLConnection connection =
                        (javax.net.ssl.HttpsURLConnection)
                                new java.net.URL(origin + "/health")
                                        .openConnection(java.net.Proxy.NO_PROXY);
                try {
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(10000);
                    connection.setInstanceFollowRedirects(false);
                    if (connection.getResponseCode() != 200
                            || !"mobilecloud-https"
                                    .equals(connection.getHeaderField("X-MemoryKit-Ingress"))
                            || connection.getHeaderField("CF-Ray") != null)
                        throw new AssertionError("Unexpected ingress");
                    byte[] leaf = connection.getServerCertificates()[0].getEncoded();
                    byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(leaf);
                    report.putString(
                            "leafSha256",
                            android.util.Base64.encodeToString(
                                    digest, android.util.Base64.NO_WRAP));
                    report.putString("result", "PASS direct HTTPS using Android trust store");
                    finish(Activity.RESULT_OK, report);
                } finally {
                    connection.disconnect();
                }
                return;
            }
            if ("revoke".equals(phase)
                    || "audit".equals(phase)
                    || "grants".equals(phase)
                    || "clean".equals(phase)) {
                ownerPanel(phase);
                report.putString("result", "PASS panel " + phase);
                finish(Activity.RESULT_OK, report);
                return;
            }
            File fixture = new File(getTargetContext().getCacheDir(), "account-smoke.json");
            JSONObject data =
                    new JSONObject(
                            new String(
                                    Files.readAllBytes(fixture.toPath()),
                                    java.nio.charset.StandardCharsets.UTF_8));
            Files.delete(fixture.toPath());
            String origin = getTargetContext().getString(R.string.service_origin);
            if (!origin.equals(data.getString("origin")))
                throw new AssertionError("Wrong APK endpoint");
            if ("direct".equals(phase) || "unplugged".equals(phase)) {
                directConsent(data, "unplugged".equals(phase));
                report.putString("result", "PASS " + phase + " consent");
                finish(Activity.RESULT_OK, report);
                return;
            }
            if (data.has("deviceProxyPort")) {
                final java.net.Proxy proxy =
                        new java.net.Proxy(
                                java.net.Proxy.Type.HTTP,
                                new java.net.InetSocketAddress(
                                        "127.0.0.1", data.getInt("deviceProxyPort")));
                java.net.ProxySelector.setDefault(
                        new java.net.ProxySelector() {
                            public java.util.List<java.net.Proxy> select(java.net.URI uri) {
                                return java.util.Collections.singletonList(proxy);
                            }

                            public void connectFailed(
                                    java.net.URI uri,
                                    java.net.SocketAddress address,
                                    java.io.IOException e) {}
                        });
            }
            boolean first = "login".equals(phase);
            String previous = first ? LoginSession.read(getTargetContext()) : null;
            if (first) LoginSession.clear(getTargetContext());
            activity =
                    startActivitySync(
                            MemoryKit.authorizationIntent(data.getString("request"))
                                    .setClass(getTargetContext(), ConsentActivity.class)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            if (first) {
                waitFor("登录后继续授权");
                if (previous != null) {
                    // The previous fixture session can already be invalid after an account
                    // rotation.
                    try {
                        new MemoryService(origin).logout(previous);
                    } catch (MemoryService.Failure e) {
                        if (e.status != 401) throw e;
                    }
                }
                submit(data.getString("username"), "incorrect-fixture-password");
                waitFor("用户名或密码不正确");
                submit(data.getString("username"), data.getString("password"));
            }
            waitFor("Agent B · agent-b");
            waitFor("读取出行偏好");
            if (LoginSession.read(getTargetContext()) == null)
                throw new AssertionError("Missing saved session");
            if (first) capture("account-consent.png");
            View deny = waitFor("拒绝申请");
            runOnMainSync(deny::performClick);
            long end = android.os.SystemClock.elapsedRealtime() + 10000;
            while (!activity.isFinishing() && android.os.SystemClock.elapsedRealtime() < end)
                Thread.sleep(100);
            if (!activity.isFinishing()) throw new AssertionError("Decision did not finish");
            report.putString(
                    "result",
                    first
                            ? "PASS account login resumed pending request"
                            : "PASS new process restored session");
            finish(Activity.RESULT_OK, report);
        } catch (Throwable error) {
            // Never include the fixture or network response in instrumentation output.
            report.putString(
                    "result",
                    "FAIL "
                            + error.getClass().getSimpleName()
                            + (error instanceof AssertionError ? " " + error.getMessage() : ""));
            finish(Activity.RESULT_CANCELED, report);
        }
    }
}
