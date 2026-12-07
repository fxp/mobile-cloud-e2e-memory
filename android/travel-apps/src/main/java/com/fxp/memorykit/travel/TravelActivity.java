package com.fxp.memorykit.travel;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowInsets;
import android.widget.*;

import com.fxp.memorykit.client.MemoryKit;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class TravelActivity extends Activity {
    private static final int CONSENT = 18;

    private static final String[] CITIES = {"杭州", "苏州"};
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private MobileAgent agent;
    private boolean writer, busy, visible, recheck, planned;
    private int city;
    private String draft = "", article = "", resumePath, resumeBody;
    private boolean needsConsent, offering;
    private String notice = "", recalled = "", pending, session;
    private int accent, ink, paper, tint, muted;
    private LinearLayout page;
    private ScrollView scroll;

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }

    private static int color(String hex) {
        return Color.parseColor(hex);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        writer = getString(R.string.role).equals("agent-a");
        accent = color(writer ? "#943F29" : "#175366");
        paper = color(writer ? "#FAF5EC" : "#F0F5F3");
        tint = color(writer ? "#F0E2CD" : "#D7E8E4");
        ink = color(writer ? "#302921" : "#13363C");
        muted = color(writer ? "#655B50" : "#4D6969");
        agent = new MobileAgent(this);
        network.execute(
                () -> {
                    try {
                        agent.importEnrollment();
                    } catch (Exception ignored) {
                        /* A request reports an unavailable enrollment. */
                    }
                });
        draft = getPreferences(0).getString("draft", "");
        article = getPreferences(0).getString("article", "");
        if (state != null) {
            resumePath = state.getString("resumePath");
            resumeBody = state.getString("resumeBody");
            draft = state.getString("draft", draft);
            article = state.getString("article", article);
            city = state.getInt("city");
            pending = state.getString("pending");
        }
        getWindow().setStatusBarColor(paper);
        getWindow().setNavigationBarColor(paper);
        getWindow()
                .getDecorView()
                .setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                                | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        scroll = new ScrollView(this);
        scroll.setBackgroundColor(paper);
        scroll.setFillViewport(true);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            scroll.setOnApplyWindowInsetsListener(
                    (v, i) -> {
                        android.graphics.Insets bars =
                                i.getInsets(
                                        WindowInsets.Type.systemBars()
                                                | WindowInsets.Type.displayCutout());
                        scroll.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                        return i;
                    });
        }
        setContentView(scroll);
        draw();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("pending", pending);
        state.putString("draft", draft);
        state.putString("article", article);
        state.putString("resumePath", resumePath);
        state.putString("resumeBody", resumeBody);
        state.putInt("city", city);
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        if (recheck && !busy && session != null && pending == null) {
            recheck = false;
            plan(false);
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        visible = false;
        if (!writer) {
            recheck = session != null;
            planned = false;
            recalled = "";
            notice = "";
            draw();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        network.shutdown();
    }

    private GradientDrawable bg(int fill, int radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radius));
        return g;
    }

    private LinearLayout stack(LinearLayout parent, int fill, int padding) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackground(bg(fill, 14));
        box.setPadding(dp(padding), dp(padding), dp(padding), dp(padding));
        parent.addView(box, new LinearLayout.LayoutParams(-1, -2));
        return box;
    }

    private TextView text(LinearLayout box, String s, int size, int col, boolean bold) {
        TextView v = new TextView(this);
        v.setText(s);
        v.setTextSize(size);
        v.setTextColor(col);
        v.setTypeface(Typeface.create("sans-serif", bold ? Typeface.BOLD : Typeface.NORMAL));
        box.addView(v);
        return v;
    }

    private void gap(LinearLayout box, int h) {
        box.addView(new View(this), new LinearLayout.LayoutParams(1, dp(h)));
    }

    private void button(LinearLayout box, String label, boolean primary, Runnable action) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(label);
        b.setTextSize(16);
        b.setTextColor(primary ? Color.WHITE : accent);
        b.setBackground(bg(primary ? accent : tint, 10));
        b.setEnabled(!busy);
        b.setAlpha(busy ? .68f : 1f);
        b.setOnClickListener(v -> action.run());
        box.addView(b, new LinearLayout.LayoutParams(-1, dp(46)));
    }

    private interface Selection {
        void set(int n);
    }

    private void options(
            LinearLayout box, String name, String[] values, int chosen, Selection pick) {
        text(box, name, 14, muted, true);
        gap(box, 5);
        LinearLayout row = new LinearLayout(this);
        box.addView(row);
        for (int i = 0; i < values.length; i++) {
            final int index = i;
            Button v = new Button(this);
            v.setAllCaps(false);
            v.setPadding(0, 0, 0, 0);
            v.setText(values[i]);
            v.setTextSize(16);
            v.setTextColor(i == chosen ? Color.WHITE : ink);
            v.setSelected(i == chosen);
            v.setEnabled(!busy);
            v.setBackground(bg(i == chosen ? accent : tint, 8));
            v.setOnClickListener(
                    w -> {
                        pick.set(index);
                        notice = "";
                        draw();
                    });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(45), 1);
            if (i > 0) lp.leftMargin = dp(7);
            row.addView(v, lp);
        }
    }

    private void draw() {
        int pos = scroll.getScrollY();
        scroll.removeAllViews();
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(19), dp(13), dp(19), dp(18));
        scroll.addView(page);
        text(page, writer ? "游记手帐" : "周末路书", 17, accent, true);
        gap(page, 13);
        if (writer) journal();
        else planner();
        gap(page, 14);
        if (!notice.isEmpty()) {
            TextView status = text(page, notice, 16, ink, true);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            gap(page, 12);
        }
        if (needsConsent) {
            button(page, "设置出行偏好权限", false, this::offerConsent);
            gap(page, 9);
        }
        {
            gap(page, 9);
            button(
                    page,
                    "隐私与记忆权限",
                    false,
                    () -> {
                        try {
                            startActivity(
                                    new Intent()
                                            .setClassName(
                                                    "com.fxp.memorykit",
                                                    "com.fxp.memorykit.MainActivity"));
                        } catch (ActivityNotFoundException e) {
                            notice = "请先安装 MemoryKit";
                            draw();
                        }
                    });
        }
        scroll.post(() -> scroll.scrollTo(0, pos));
    }

    private void journal() {
        text(page, "把旅途写成故事", 31, ink, true);
        gap(page, 4);
        text(page, "记下去过的地方、沿途的小事，还有下次想延续的习惯。", 15, muted, false);
        gap(page, 16);
        if (!article.isEmpty()) {
            LinearLayout story = stack(page, Color.WHITE, 16);
            text(story, "我的旅行片段", 21, ink, true);
            gap(story, 10);
            text(story, article, 17, ink, false);
            gap(page, 14);
        }
        LinearLayout writing = stack(page, Color.WHITE, 14);
        text(writing, "旅途随记", 14, muted, true);
        EditText editor = new EditText(this);
        editor.setContentDescription("旅途随记");
        editor.setHint("例如：周六去了杭州，沿苏堤慢慢散步。我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。");
        editor.setTextSize(17);
        editor.setTextColor(ink);
        editor.setGravity(android.view.Gravity.TOP);
        editor.setMinLines(4);
        editor.setMaxLines(7);
        editor.setText(draft);
        editor.setEnabled(!busy);
        editor.addTextChangedListener(
                new TextWatcher() {
                    public void beforeTextChanged(
                            CharSequence s, int start, int count, int after) {}

                    public void onTextChanged(CharSequence s, int start, int before, int count) {
                        draft = s.toString();
                    }

                    public void afterTextChanged(Editable e) {}
                });
        writing.addView(editor, new LinearLayout.LayoutParams(-1, -2));
        gap(page, 12);
        button(page, busy ? "正在整理…" : "整理成游记", true, this::saveJournal);
    }

    private void saveJournal() {
        if (draft.trim().isEmpty()) {
            notice = "先写下几个旅行片段吧。";
            draw();
            return;
        }
        if (draft.length() > 12000) {
            notice = "请把这篇随记控制在一万二千字以内。";
            draw();
            return;
        }
        ((android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(scroll.getWindowToken(), 0);
        // Preserve the author's words. Local paragraphs are retained independently of sharing.
        article = draft.trim().replaceAll("[\\t ]*\\n[\\t ]*", "\n\n");
        getPreferences(0).edit().putString("draft", draft).putString("article", article).apply();
        run("/journal", json("journal", article), null);
    }

    private void offerConsent() {
        if (offering || isFinishing()) return;
        offering = true;
        new AlertDialog.Builder(this)
                .setTitle(writer ? "让下次旅行更懂你" : "按你的习惯安排这次出行")
                .setMessage(
                        writer
                                ? "允许游记助手把文中明确表达的出行习惯记下来？整篇游记保留在本机。首次授权后，后续整理游记可自动更新出行偏好，你随时可以撤销。"
                                : "允许行程助手使用你已记下的出行偏好？首次授权后，后续行程会自动参考这些习惯，你随时可以撤销。")
                .setPositiveButton("前往授权", (d, which) -> authorize())
                .setNegativeButton(
                        "暂时不用",
                        (d, which) -> {
                            notice = writer ? "游记已保存在本机。" : "可稍后在隐私与记忆权限中设置。";
                            draw();
                        })
                .setOnDismissListener(d -> offering = false)
                .show();
    }

    private void planner() {
        text(page, "周末一日游", 31, ink, true);
        gap(page, 3);
        text(page, "选一个目的地，按你的出行习惯安排一天。", 15, muted, false);
        gap(page, 15);
        LinearLayout destination = stack(page, Color.WHITE, 14);
        options(
                destination,
                "目的地",
                CITIES,
                city,
                i -> {
                    city = i;
                    planned = false;
                    recalled = "";
                });
        gap(page, 12);
        if (planned) {
            LinearLayout route = stack(page, color("#DCEBE4"), 15);
            text(route, CITIES[city] + " · 一日路线", 22, ink, true);
            gap(route, 8);
            text(route, "交通安排", 14, accent, true);
            text(route, recalled.isEmpty() ? "按常规交通安排出发。" : recalled, 17, ink, true);
            gap(route, 10);
            text(
                    route,
                    city == 0 ? "抵达后　湖滨步行 → 苏堤\n傍晚　　北山街看西湖日落" : "抵达后　平江路步行 → 拙政园\n傍晚　　山塘街沿河散步",
                    15,
                    ink,
                    false);
            text(route, recalled.isEmpty() ? "本次未找到出行偏好" : "已参考你以往的出行习惯", 13, accent, false);
            gap(page, 12);
        }
        button(page, busy ? "正在规划…" : "生成我的行程", true, () -> plan(true));
        if (session != null) {
            gap(page, 8);
            button(page, "更新当前行程", false, () -> plan(false));
        }
    }

    private JSONObject json(String key, Object value) {
        JSONObject o = new JSONObject();
        try {
            o.put(key, value);
        } catch (org.json.JSONException e) {
            throw new IllegalArgumentException(e);
        }
        return o;
    }

    private void authorize() {
        JSONObject body =
                json("purpose", writer ? "从游记中记住明确表达的出行习惯，用于下次旅行" : "参考已保存的出行习惯，安排本次周末行程");
        try {
            body.put("operations", new JSONArray().put(writer ? "write" : "read"));
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
        run("/authorize", body, null);
    }

    private void plan(boolean fresh) {
        if (busy) return;
        JSONObject body = json("task", "请帮我规划" + CITIES[city] + "周末一日游。");
        try {
            body.put("keepSession", fresh);
            body.put("includePreference", true);
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
        planned = false;
        recalled = "";
        run("/plan", body, fresh ? null : session);
    }

    private void run(String path, JSONObject input, String handle) {
        if (busy) return;
        busy = true;
        notice = "";
        draw();
        String previous = path.equals("/plan") && handle == null ? session : null;
        if (previous != null) session = null;
        network.execute(
                () -> {
                    JSONObject reply = null;
                    try {
                        if (previous != null) {
                            try {
                                agent.call("/session/close", new JSONObject(), previous);
                            } catch (Exception ignored) {
                                /* Expires server-side. */
                            }
                        }
                        reply = agent.call(path, input, handle);
                    } catch (Exception ignored) {
                        /* Keep transport errors free of user content. */
                    }
                    final JSONObject result = reply;
                    runOnUiThread(
                            () -> {
                                if (isDestroyed() || isFinishing()) return;
                                busy = false;
                                if (result == null) notice = "连接失败，请检查网络或设备登记后再试。";
                                else handle(path, input, handle, result);
                                draw();
                                if (visible && recheck && session != null && !busy) {
                                    recheck = false;
                                    plan(false);
                                }
                            });
                });
    }

    private void handle(String path, JSONObject input, String handle, JSONObject reply) {
        int code = reply.optInt("status");
        JSONObject data = reply.optJSONObject("body");
        if (code == 403) {
            planned = false;
            recalled = "";
            notice = writer ? "游记已保存在本机，出行偏好尚未同步。" : "出行偏好不可用，请重新设置权限。";
            resumePath = path;
            resumeBody = input.toString();
            needsConsent = true;
            if (handle == null) offerConsent();
            return;
        }
        if (code == 401 && handle != null) {
            session = null;
            notice = "此行程会话已过期，请新建行程。";
            return;
        }
        if (data == null || code < 200 || code >= 300) {
            notice = "服务暂不可用，请重试。";
            return;
        }
        if (path.equals("/authorize")) {
            pending = data.optString("id");
            try {
                MemoryKit.requestAuthorization(this, pending, CONSENT);
            } catch (ActivityNotFoundException e) {
                notice = "请先安装 MemoryKit";
            }
        } else if (path.equals("/journal")) {
            needsConsent = false;
            notice = data.optBoolean("remembered") ? "游记已保存 · 下次出行会记得你的习惯" : "游记已保存";

        } else {
            if (handle == null && !"fresh".equals(reply.optString("mode"))) {
                notice = "新会话未建立，请重试。";
                return;
            }
            if (data.has("session")) session = data.optString("session");
            if (!visible) {
                recheck = session != null;
                return;
            }
            needsConsent = false;
            planned = true;
            recalled = data.optString("preference");
            notice = "";
        }
    }

    @Override
    protected void onActivityResult(int request, int code, Intent data) {
        super.onActivityResult(request, code, data);
        if (request != CONSENT) return;
        String verdict = MemoryKit.decision(pending, code, data);
        pending = null;
        if ("approved".equals(verdict) && resumePath != null && resumeBody != null) {
            String path = resumePath, body = resumeBody;
            resumePath = null;
            resumeBody = null;
            needsConsent = false;
            try {
                run(path, new JSONObject(body), null);
            } catch (org.json.JSONException e) {
                notice = "请重新提交这次操作。";
                draw();
            }
        } else {
            notice = writer ? "游记已保存在本机。" : "本次未使用出行偏好。";
            draw();
        }
    }
}
