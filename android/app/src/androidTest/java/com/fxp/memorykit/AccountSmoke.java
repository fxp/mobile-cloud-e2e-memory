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
import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/** Operates only this app's views. No keyboard injection or credentials in instrumentation arguments. */
public final class AccountSmoke extends Instrumentation {
    private Activity activity;
    private String phase;
    @Override public void onCreate(Bundle args) { super.onCreate(args); phase = args.getString("phase"); start(); }

    private View find(View v, String label) {
        if (v instanceof TextView && !(v instanceof EditText) && label.contentEquals(((TextView)v).getText())) return v;
        if (v instanceof ViewGroup) {
            ViewGroup group = (ViewGroup)v;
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
        View submit = waitFor("登录");
        runOnMainSync(() -> {
            ((EditText)activity.findViewById(R.id.owner_username)).setText(user);
            ((EditText)activity.findViewById(R.id.owner_password)).setText(pass);
            submit.performClick();
        });
    }

    private void capture() throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        int[] result = {-1};
        View view = activity.getWindow().getDecorView();
        Bitmap bitmap = Bitmap.createBitmap(view.getWidth(), view.getHeight(), Bitmap.Config.ARGB_8888);
        PixelCopy.request(activity.getWindow(), bitmap, code -> { result[0] = code; done.countDown(); },
            new Handler(Looper.getMainLooper()));
        if (!done.await(3, TimeUnit.SECONDS) || result[0] != PixelCopy.SUCCESS) throw new AssertionError("Window capture failed");
        try (FileOutputStream out = new FileOutputStream(new File(getTargetContext().getCacheDir(), "account-consent.png"))) {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
        } finally { bitmap.recycle(); }
    }

    @Override public void onStart() {
        Bundle report = new Bundle();
        try {
            File fixture = new File(getTargetContext().getCacheDir(), "account-smoke.json");
            JSONObject data = new JSONObject(new String(Files.readAllBytes(fixture.toPath()), java.nio.charset.StandardCharsets.UTF_8));
            Files.delete(fixture.toPath());
            String origin = getTargetContext().getString(R.string.service_origin);
            if (!origin.equals(data.getString("origin"))) throw new AssertionError("Wrong APK endpoint");
            if (data.has("deviceProxyPort")) {
                final java.net.Proxy proxy = new java.net.Proxy(java.net.Proxy.Type.HTTP,
                    new java.net.InetSocketAddress("127.0.0.1", data.getInt("deviceProxyPort")));
                java.net.ProxySelector.setDefault(new java.net.ProxySelector() {
                    public java.util.List<java.net.Proxy> select(java.net.URI uri) {
                        return java.util.Collections.singletonList(proxy);
                    }
                    public void connectFailed(java.net.URI uri, java.net.SocketAddress address, java.io.IOException e) {}
                });
            }
            boolean first = "login".equals(phase);
            String previous = first ? LoginSession.read(getTargetContext()) : null;
            if (first) LoginSession.clear(getTargetContext());
            activity = startActivitySync(MemoryKit.authorizationIntent(data.getString("request"))
                .setClass(getTargetContext(), ConsentActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            if (first) {
                waitFor("登录后继续授权");
                if (previous != null) {
                    // The previous fixture session can already be invalid after an account rotation.
                    try { new MemoryService(origin).logout(previous); }
                    catch (MemoryService.Failure e) { if (e.status != 401) throw e; }
                }
                submit(data.getString("username"), "incorrect-fixture-password");
                waitFor("用户名或密码不正确");
                submit(data.getString("username"), data.getString("password"));
            }
            waitFor("Agent B · agent-b");
            waitFor("读取出行偏好");
            if (LoginSession.read(getTargetContext()) == null) throw new AssertionError("Missing saved session");
            if (first) capture();
            View deny = waitFor("拒绝申请");
            runOnMainSync(deny::performClick);
            long end = android.os.SystemClock.elapsedRealtime() + 10000;
            while (!activity.isFinishing() && android.os.SystemClock.elapsedRealtime() < end) Thread.sleep(100);
            if (!activity.isFinishing()) throw new AssertionError("Decision did not finish");
            report.putString("result", first ? "PASS account login resumed pending request" : "PASS new process restored session");
            finish(Activity.RESULT_OK, report);
        } catch (Throwable error) {
            // Never include the fixture or network response in instrumentation output.
            report.putString("result", "FAIL " + error.getClass().getSimpleName() +
                (error instanceof AssertionError ? " " + error.getMessage() : ""));
            finish(Activity.RESULT_CANCELED, report);
        }
    }
}
