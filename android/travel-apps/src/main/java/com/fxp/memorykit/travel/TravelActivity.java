package com.fxp.memorykit.travel;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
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
    private static final int MICROPHONE = 19;
    private static final int ENROLLMENT = 20;
    private boolean connecting, needsConnection, connectionHadIdentity;
    private String connectionUser;

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private MobileAgent agent;
    private boolean writer, busy, visible, recheck, planned;
    private String draft = "", article = "", resumePath, resumeBody;
    private String articleTitle = "",
            entryId,
            tripRequest = "",
            itineraryTitle = "",
            itineraryBody = "";
    private VoiceInput voice;
    private boolean listening;
    private String voicePrefix = "";
    private EditText inputEditor;
    private boolean needsConsent, offering;
    private String notice = "", recalled = "", pending, session;
    private int accent, ink, paper, tint, muted;
    private LinearLayout page;
    private ScrollView scroll;

    private android.content.SharedPreferences localPreferences() {
        String uid = agent.userId();
        return uid == null ? super.getPreferences(0) : getSharedPreferences("travel." + uid, 0);
    }

    private void restoreLocal() {
        android.content.SharedPreferences p = localPreferences();
        draft = p.getString("draft", "");
        article = p.getString("article", "");
        articleTitle = p.getString("articleTitle", "");
        entryId = p.getString("entryId", null);
        tripRequest = p.getString("tripRequest", "");
    }

    private void connectMemoryKit() {
        if (busy || connecting) return;
        try {
            connectionUser = agent.userId();
            connectionHadIdentity = agent.enrolled();
            JSONObject prepared = agent.prepareEnrollment();
            connecting = true;
            MemoryKit.requestEnrollment(
                    this,
                    getString(R.string.memorykit_package),
                    getString(R.string.role),
                    prepared.getString("id"),
                    prepared.getString("box"),
                    ENROLLMENT);
        } catch (Exception error) {
            connecting = false;
            agent.cancelEnrollment();
            notice = "请先安装同一发行方的 MemoryKit，再连接记忆。";
            draw();
        }
    }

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
        voice =
                new VoiceInput(
                        this,
                        new VoiceInput.Listener() {
                            public void onState(boolean active, String message) {
                                if (isDestroyed() || isFinishing()) return;
                                listening = active;
                                notice = message;
                                draw();
                            }

                            public void onText(String text) {
                                if (isDestroyed() || isFinishing()) return;
                                String value = voicePrefix + text;
                                int limit = writer ? 12000 : 4096;
                                if (value.length() > limit) value = value.substring(0, limit);
                                if (writer) draft = value;
                                else tripRequest = value;
                                if (inputEditor != null) {
                                    inputEditor.setText(value);
                                    inputEditor.setSelection(value.length());
                                }
                            }
                        });
        network.execute(
                () -> {
                    try {
                        agent.importEnrollment();
                    } catch (Exception ignored) {
                        /* A request reports an unavailable enrollment. */
                    }
                });
        draft = localPreferences().getString("draft", "");
        article = localPreferences().getString("article", "");
        articleTitle = localPreferences().getString("articleTitle", "");
        entryId = localPreferences().getString("entryId", null);
        tripRequest = localPreferences().getString("tripRequest", "");
        if (state != null) {
            connecting = state.getBoolean("connecting");
            connectionHadIdentity = state.getBoolean("connectionHadIdentity");
            connectionUser = state.getString("connectionUser");
            resumePath = state.getString("resumePath");
            resumeBody = state.getString("resumeBody");
            draft = state.getString("draft", draft);
            article = state.getString("article", article);
            articleTitle = state.getString("articleTitle", articleTitle);
            entryId = state.getString("entryId", entryId);
            tripRequest = state.getString("tripRequest", tripRequest);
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
        state.putBoolean("connecting", connecting);
        state.putBoolean("connectionHadIdentity", connectionHadIdentity);
        state.putString("connectionUser", connectionUser);
        state.putString("pending", pending);
        state.putString("draft", draft);
        state.putString("article", article);
        state.putString("articleTitle", articleTitle);
        state.putString("entryId", entryId);
        state.putString("tripRequest", tripRequest);
        state.putString("resumePath", resumePath);
        state.putString("resumeBody", resumeBody);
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
        voice.cancel();
        listening = false;
        localPreferences()
                .edit()
                .putString("draft", draft)
                .putString("tripRequest", tripRequest)
                .apply();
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
        voice.close();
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
        b.setEnabled(!busy && (!listening || label.equals("结束口述")));
        b.setAlpha(busy ? .68f : 1f);
        b.setOnClickListener(v -> action.run());
        box.addView(b, new LinearLayout.LayoutParams(-1, dp(46)));
    }

    private void draw() {
        int pos = scroll.getScrollY();
        inputEditor = null;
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
        if (BuildConfig.SELF_SERVICE
                && (needsConnection || !agent.enrolled() || agent.userId() == null)
                && !listening) {
            button(page, "连接 MemoryKit", true, this::connectMemoryKit);
            gap(page, 9);
        }
        if (needsConsent && !listening) {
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
                            if (!MemoryKit.samePublisher(
                                    this, getString(R.string.memorykit_package)))
                                throw new ActivityNotFoundException();
                            startActivity(
                                    new Intent()
                                            .setClassName(
                                                    getString(R.string.memorykit_package),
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
        text(page, "说说这次旅行", 31, ink, true);
        gap(page, 4);
        text(page, "讲讲去了哪里、遇见什么，助手帮你写成一篇随记。", 15, muted, false);
        gap(page, 16);
        LinearLayout writing = stack(page, Color.WHITE, 14);
        text(writing, "旅途片段", 14, muted, true);
        inputEditor =
                editor(
                        writing,
                        "旅途随记",
                        draft,
                        "例如：今天去了杭州，沿苏堤散步。最喜欢湖边那段安静的小路……",
                        value -> draft = value);
        gap(page, 10);
        button(page, listening ? "结束口述" : "口述旅途", false, this::toggleVoice);
        gap(page, 9);
        button(page, busy ? "正在整理…" : "帮我写成随记", true, this::composeJournal);
        if (!article.isEmpty()) {
            gap(page, 18);
            LinearLayout story = stack(page, Color.WHITE, 14);
            text(story, "随记草稿", 14, muted, true);
            editor(story, "随记标题", articleTitle, "给这篇随记起个名字", value -> articleTitle = value)
                    .setSingleLine();
            EditText body = editor(story, "随记正文", article, "", value -> article = value);
            body.setMinLines(5);
            body.setMaxLines(12);
            gap(page, 12);
            button(page, "保存随记", true, this::saveJournal);
            gap(page, 8);
            button(page, "分享随记", false, () -> share(articleTitle, article));
            if (entryId != null) {
                gap(page, 8);
                button(
                        page,
                        "写下一篇",
                        false,
                        () -> {
                            draft = "";
                            article = "";
                            articleTitle = "";
                            entryId = null;
                            notice = "";
                            localPreferences()
                                    .edit()
                                    .remove("draft")
                                    .remove("article")
                                    .remove("articleTitle")
                                    .remove("entryId")
                                    .apply();
                            draw();
                        });
            }
        }
        gap(page, 12);
        button(page, "我的随记", false, this::openJournals);
        gap(page, 8);
        text(page, "语音在本机转写。整理文字由 BigModel 完成。", 12, muted, false);
    }

    private interface Changed {
        void accept(String text);
    }

    private EditText editor(
            LinearLayout box, String label, String value, String hint, Changed change) {
        EditText edit = new EditText(this);
        edit.setContentDescription(label);
        edit.setHint(hint);
        edit.setTextSize(17);
        edit.setTextColor(ink);
        edit.setGravity(android.view.Gravity.TOP);
        edit.setMinLines(3);
        edit.setMaxLines(7);
        int limit =
                label.equals("随记标题")
                        ? 100
                        : label.equals("随记正文") ? 16000 : label.equals("行程需求") ? 4096 : 12000;
        edit.setFilters(
                new android.text.InputFilter[] {new android.text.InputFilter.LengthFilter(limit)});
        edit.setText(value);
        edit.setEnabled(!busy && !listening);
        edit.setSaveEnabled(false);
        edit.addTextChangedListener(
                new TextWatcher() {
                    public void beforeTextChanged(
                            CharSequence s, int start, int count, int after) {}

                    public void onTextChanged(CharSequence s, int start, int before, int count) {
                        change.accept(s.toString());
                    }

                    public void afterTextChanged(Editable e) {}
                });
        box.addView(edit, new LinearLayout.LayoutParams(-1, -2));
        return edit;
    }

    private void toggleVoice() {
        if (listening) {
            voice.stop();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE);
            return;
        }
        voicePrefix = writer ? draft : tripRequest;
        if (!voicePrefix.isEmpty() && !voicePrefix.endsWith("。")) voicePrefix += "。";
        voice.start();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request != MICROPHONE) return;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) toggleVoice();
        else {
            notice = "麦克风未获准，仍可键盘输入。";
            draw();
        }
    }

    private void hideKeyboard() {
        ((android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(scroll.getWindowToken(), 0);
    }

    private void composeJournal() {
        if (draft.trim().isEmpty()) {
            notice = "先说说这次旅行，或输入几个片段。";
            draw();
            return;
        }
        if (draft.length() > 12000) {
            notice = "请把片段控制在一万二千字以内。";
            draw();
            return;
        }
        hideKeyboard();
        localPreferences().edit().putString("draft", draft).apply();
        run("/compose", json("journal", draft), null);
    }

    private void saveJournal() {
        if (article.trim().isEmpty()) {
            notice = "随记正文还没有内容。";
            draw();
            return;
        }
        hideKeyboard();
        if (articleTitle.trim().isEmpty()) articleTitle = "旅行随记";
        if (entryId == null) entryId = java.util.UUID.randomUUID().toString();
        try {
            JSONArray saved = new JSONArray(localPreferences().getString("entries", "[]"));
            JSONArray updated = new JSONArray();
            updated.put(
                    new JSONObject()
                            .put("id", entryId)
                            .put("title", articleTitle)
                            .put("body", article)
                            .put("source", draft)
                            .put("savedAt", System.currentTimeMillis()));
            for (int i = 0; i < saved.length(); i++)
                if (!entryId.equals(saved.getJSONObject(i).optString("id")))
                    updated.put(saved.getJSONObject(i));
            if (!localPreferences()
                    .edit()
                    .putString("entries", updated.toString())
                    .putString("draft", draft)
                    .putString("article", article)
                    .putString("articleTitle", articleTitle)
                    .putString("entryId", entryId)
                    .commit()) throw new IllegalStateException("Local save failed");
        } catch (Exception error) {
            notice = "本机保存失败，请重试。";
            draw();
            return;
        }
        if (draft.trim().isEmpty()) {
            notice = "随记已保存";
            draw();
            return;
        }
        // Store habits from the user's source, never from model-generated prose.
        run("/journal", json("journal", draft), null);
    }

    private void openJournals() {
        try {
            JSONArray entries = new JSONArray(localPreferences().getString("entries", "[]"));
            if (entries.length() == 0) {
                notice = "还没有保存的随记。";
                draw();
                return;
            }
            String[] names = new String[entries.length()];
            for (int i = 0; i < names.length; i++)
                names[i] = entries.getJSONObject(i).optString("title", "旅行随记");
            new AlertDialog.Builder(this)
                    .setTitle("我的随记")
                    .setItems(
                            names,
                            (dialog, index) -> {
                                try {
                                    JSONObject item = entries.getJSONObject(index);
                                    String selectedId = item.getString("id");
                                    Runnable open =
                                            () -> {
                                                entryId = selectedId;
                                                draft = item.optString("source");
                                                article = item.optString("body");
                                                articleTitle = item.optString("title");
                                                notice = "";
                                                draw();
                                            };
                                    if (!draft.isEmpty() || !article.isEmpty()) {
                                        new AlertDialog.Builder(this)
                                                .setTitle("打开这篇随记？")
                                                .setMessage("编辑区的当前草稿会被替换，请先保存需要保留的修改。")
                                                .setPositiveButton("打开随记", (d, which) -> open.run())
                                                .setNegativeButton("返回", null)
                                                .show();
                                    } else open.run();
                                } catch (org.json.JSONException error) {
                                    notice = "这篇随记暂时无法打开。";
                                    draw();
                                }
                            })
                    .setNegativeButton("返回", null)
                    .show();
        } catch (org.json.JSONException error) {
            notice = "随记列表暂时无法打开。";
            draw();
        }
    }

    private void share(String title, String body) {
        Intent intent =
                new Intent(Intent.ACTION_SEND)
                        .setType("text/plain")
                        .putExtra(Intent.EXTRA_SUBJECT, title)
                        .putExtra(Intent.EXTRA_TEXT, title + "\n\n" + body);
        startActivity(Intent.createChooser(intent, "分享文字"));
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
                            notice = writer ? "随记已保存在本机。" : "可稍后在隐私与记忆权限中设置。";
                            draw();
                        })
                .setOnDismissListener(d -> offering = false)
                .show();
    }

    private void planner() {
        text(page, "下一站，去哪里？", 30, ink, true);
        gap(page, 4);
        text(page, "说说目的地、同行的人和想怎么玩，助手来安排。", 15, muted, false);
        gap(page, 15);
        LinearLayout request = stack(page, Color.WHITE, 14);
        text(request, "这次出行", 14, muted, true);
        inputEditor =
                editor(
                        request,
                        "行程需求",
                        tripRequest,
                        "例如：周末带父母去杭州两天，想逛西湖和博物馆，不要安排太赶。",
                        value -> tripRequest = value);
        gap(page, 10);
        button(page, listening ? "结束口述" : "口述出行需求", false, this::toggleVoice);
        gap(page, 9);
        button(page, busy ? "正在规划…" : "生成我的行程", true, () -> plan(true));
        if (planned) {
            gap(page, 18);
            LinearLayout route = stack(page, color("#DCEBE4"), 15);
            text(route, itineraryTitle.isEmpty() ? "这次的行程" : itineraryTitle, 23, ink, true);
            gap(route, 10);
            if (!recalled.isEmpty()) {
                text(route, "参考你的出行习惯", 13, accent, true);
                text(route, recalled, 15, ink, false);
                gap(route, 12);
            }
            text(route, itineraryBody, 16, ink, false);
            gap(page, 10);
            button(page, "分享行程", false, () -> share(itineraryTitle, itineraryBody));
        }
        if (session != null) {
            gap(page, 9);
            button(page, "更新当前行程", false, () -> plan(false));
        }
        gap(page, 10);
        text(page, "文字需求和获准的偏好交给 BigModel 生成路线建议。", 12, muted, false);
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
        if (tripRequest.trim().isEmpty()) {
            notice = "先说说想去哪里、去几天吧。";
            draw();
            return;
        }
        hideKeyboard();
        localPreferences().edit().putString("tripRequest", tripRequest).apply();
        JSONObject body = json("task", tripRequest);
        try {
            body.put("keepSession", fresh);
            body.put("includePreference", true);
            body.put("generate", true);
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
        planned = false;
        recalled = "";
        run("/plan", body, fresh ? null : session);
    }

    private void run(String path, JSONObject input, String handle) {
        if (busy || connecting) return;
        if (BuildConfig.SELF_SERVICE
                && (needsConnection || !agent.enrolled() || agent.userId() == null)) {
            resumePath = path;
            resumeBody = input.toString();
            connectMemoryKit();
            return;
        }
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
                    } catch (MobileAgent.EnrollmentRequired ignored) {
                        reply = json("status", 401);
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
        if (code == 401 && BuildConfig.SELF_SERVICE) {
            needsConnection = true;
            session = null;
            planned = false;
            recalled = "";
            resumePath = path;
            resumeBody = input.toString();
            notice = "请重新连接 MemoryKit，再继续使用。";
            return;
        }
        if (code == 403) {
            planned = false;
            recalled = "";
            notice = writer ? "随记已保存在本机，出行偏好尚未同步。" : "出行偏好不可用，请重新设置权限。";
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
            String failure = data == null ? "" : data.optString("code");
            notice = failure.startsWith("MODEL_") ? "整理服务暂不可用，输入已保留，可以稍后重试。" : "服务暂不可用，请重试。";
            return;
        }
        if (path.equals("/authorize")) {
            pending = data.optString("id");
            try {
                MemoryKit.requestAuthorization(
                        this, getString(R.string.memorykit_package), pending, CONSENT);
            } catch (ActivityNotFoundException e) {
                notice = "请先安装 MemoryKit";
            }
        } else if (path.equals("/compose")) {
            articleTitle = data.optString("title");
            article = data.optString("body");
            entryId = null;
            notice = "随记已整理好，可以修改后保存。";
        } else if (path.equals("/journal")) {
            needsConsent = false;
            notice = data.optBoolean("remembered") ? "随记已保存 · 下次出行会记得你的习惯" : "随记已保存";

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
            JSONObject itinerary = data.optJSONObject("itinerary");
            if (itinerary == null) {
                notice = "行程生成服务暂不可用，请稍后重试。";
                return;
            }
            itineraryTitle = itinerary.optString("title");
            itineraryBody = itinerary.optString("body");
            planned = true;
            recalled = data.optString("preference");
            notice = "";
        }
    }

    @Override
    protected void onActivityResult(int request, int code, Intent data) {
        super.onActivityResult(request, code, data);
        if (request == ENROLLMENT) {
            connecting = false;
            if (code != RESULT_OK || data == null) {
                agent.cancelEnrollment();
                notice = "本次未连接 MemoryKit，输入仍已保留。";
                draw();
                return;
            }
            busy = true;
            draw();
            network.execute(
                    () -> {
                        String uid = null;
                        try {
                            uid =
                                    agent.completeEnrollment(
                                            data.getStringExtra("install_id"),
                                            data.getStringExtra("claim"),
                                            data.getStringExtra("user_id"));
                        } catch (Exception ignored) {
                            agent.cancelEnrollment();
                        }
                        final String user = uid;
                        runOnUiThread(
                                () -> {
                                    if (isDestroyed() || isFinishing()) return;
                                    busy = false;
                                    if (user == null) {
                                        needsConnection = true;
                                        notice = "连接尚未完成，请重新连接 MemoryKit。";
                                        draw();
                                        return;
                                    }
                                    needsConnection = false;
                                    session = null;
                                    planned = false;
                                    recalled = "";
                                    if (connectionHadIdentity
                                            && !java.util.Objects.equals(connectionUser, user)) {
                                        restoreLocal();
                                        resumePath = null;
                                        resumeBody = null;
                                        notice = "已连接当前账号，可以开始新的随记或行程。";
                                        draw();
                                        return;
                                    }
                                    localPreferences()
                                            .edit()
                                            .putString("draft", draft)
                                            .putString("article", article)
                                            .putString("articleTitle", articleTitle)
                                            .putString("tripRequest", tripRequest)
                                            .apply();
                                    String path = resumePath, body = resumeBody;
                                    resumePath = null;
                                    resumeBody = null;
                                    if (path != null && body != null)
                                        try {
                                            run(path, new JSONObject(body), null);
                                        } catch (Exception ignored) {
                                            notice = "已连接，请重新提交这次操作。";
                                            draw();
                                        }
                                    else {
                                        notice = "已连接 MemoryKit。";
                                        draw();
                                    }
                                });
                    });
            return;
        }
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
            notice = writer ? "随记已保存在本机。" : "本次未使用出行偏好。";
            draw();
        }
    }
}
