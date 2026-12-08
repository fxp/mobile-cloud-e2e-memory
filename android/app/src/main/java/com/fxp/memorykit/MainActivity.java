package com.fxp.memorykit;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final int PAPER = 0xfff5f7f3,
            INK = 0xff19372f,
            MUTED = 0xff53685d,
            GREEN = 0xff24694e,
            LIGHT = 0xffe5eee0,
            WHITE = 0xffffffff,
            LINE = 0xffd3dfd3;
    private static final int FULL = -1, WRAP = -2;
    private static final ExecutorService NETWORK = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    // Retained across rotation, never written to saved instance state or preferences.
    private static final class Session {
        final MemoryService api;

        Session(String origin) {
            api = new MemoryService(origin);
        }

        String token, selection, tab = "记忆类别";
        String phone = "", challenge, challengePhone;
        boolean accountMode;
    }

    private static String ownerToken;
    private boolean consentScreen;
    private boolean enrollmentScreen;
    private JSONObject enrollment;
    private JSONArray devices = new JSONArray();
    private String requestId;
    private JSONObject request;
    private Session state;
    private MemoryService.Directory directory;
    private JSONArray events = new JSONArray();
    private boolean busy, verified, resumed;
    private String notice = "";
    private boolean error;
    private LinearLayout root, body;
    private ScrollView scroll;
    private String lastPage;
    private android.window.OnBackInvokedCallback platformBack;
    private EditText username, password;
    private EditText phoneInput, codeInput;
    private Button signIn;
    private final Runnable expiration =
            () -> {
                if (resumed && !busy) refresh();
            };
    private static final DateTimeFormatter TIME =
            DateTimeFormatter.ofPattern("MM-dd HH:mm").withZone(ZoneId.systemDefault());

    @Override
    public void onCreate(Bundle extras) {
        super.onCreate(extras);
        state = (Session) getLastNonConfigurationInstance();
        if (state == null) state = new Session(getString(R.string.service_origin));
        consentScreen = this instanceof ConsentActivity;
        enrollmentScreen = this instanceof EnrollmentActivity;
        if (enrollmentScreen) {
            enrollment = EnrollmentActivity.validated(this);
            if (enrollment == null) {
                finish();
                return;
            }
        }
        if (consentScreen) {
            requestId = ConsentActivity.requestId(getIntent());
            if (requestId == null) {
                finish();
                return;
            }
            if (android.os.Build.VERSION.SDK_INT >= 31) getWindow().setHideOverlayWindows(true);
        }
        if (enrollmentScreen && android.os.Build.VERSION.SDK_INT >= 31)
            getWindow().setHideOverlayWindows(true);
        if (ownerToken == null) ownerToken = LoginSession.read(this);
        state.token = ownerToken;
        root = column();
        root.setFocusableInTouchMode(true);
        root.setBackgroundColor(PAPER);
        getWindow()
                .getDecorView()
                .setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                                | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        root.setOnApplyWindowInsetsListener(
                (v, insets) -> {
                    if (android.os.Build.VERSION.SDK_INT >= 30) {
                        android.graphics.Insets bars =
                                insets.getInsets(
                                        WindowInsets.Type.systemBars()
                                                | WindowInsets.Type.displayCutout()
                                                | WindowInsets.Type.ime());
                        root.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    } else root.setPadding(0, 0, 0, 0);
                    return insets;
                });
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        setContentView(root);
        render();
    }

    @Override
    public Object onRetainNonConfigurationInstance() {
        if (phoneInput != null) state.phone = phoneInput.getText().toString();
        return state;
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (isFinishing()) return;
        if (ownerToken == null && state.token != null) {
            reset();
            render();
        }
        if (ownerToken != null && !ownerToken.equals(state.token)) {
            state.token = ownerToken;
            directory = null;
            request = null;
            render();
        }
        if (state.token != null && !busy) refresh();
    }

    @Override
    protected void onPause() {
        resumed = false;
        main.removeCallbacks(expiration);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (state.selection == null) super.onBackPressed();
        else goBack();
    }

    private void syncBackAction(boolean detail) {
        if (android.os.Build.VERSION.SDK_INT < 33) return;
        if (detail && platformBack == null) {
            platformBack = this::goBack;
            getOnBackInvokedDispatcher()
                    .registerOnBackInvokedCallback(
                            android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, platformBack);
        } else if (!detail && platformBack != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(platformBack);
            platformBack = null;
        }
    }

    private void goBack() {
        state.selection = null;
        notice = "";
        render();
    }

    private int dp(int v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    private void pad(View v, int h, int y) {
        v.setPadding(dp(h), dp(y), dp(h), dp(y));
    }

    private GradientDrawable shape(int color, int radius, boolean stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        if (stroke) d.setStroke(dp(1), LINE);
        return d;
    }

    private LinearLayout column() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    private LinearLayout row() {
        LinearLayout l = new LinearLayout(this);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return t;
    }

    private void gap(LinearLayout l, int n) {
        l.addView(new View(this), 1, dp(n));
    }

    private void stretch(LinearLayout l, View v) {
        l.addView(v, new LinearLayout.LayoutParams(0, WRAP, 1));
    }

    private Button button(String label, boolean primary, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(14);
        b.setAllCaps(false);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setTextColor(primary ? WHITE : GREEN);
        b.setMinHeight(dp(44));
        b.setMinimumHeight(dp(44));
        pad(b, 12, 6);
        b.setStateListAnimator(null);
        b.setBackground(shape(primary ? GREEN : LIGHT, 12, false));
        b.setEnabled(!busy);
        b.setAlpha(busy ? .65f : 1);
        b.setOnClickListener(v -> action.run());
        return b;
    }

    private LinearLayout card() {
        LinearLayout c = column();
        c.setBackground(shape(WHITE, 17, true));
        pad(c, 16, 13);
        body.addView(c);
        gap(body, 10);
        return c;
    }

    private void render() {
        boolean login = state.token == null;
        syncBackAction(!consentScreen && !enrollmentScreen && !login && state.selection != null);
        String page = login ? "login" : state.tab + "/" + state.selection;
        int offset = page.equals(lastPage) && scroll != null ? scroll.getScrollY() : 0;
        lastPage = page;
        String name =
                username == null
                        ? getSharedPreferences("login", MODE_PRIVATE).getString("username", "")
                        : username.getText().toString();
        if (phoneInput != null) state.phone = phoneInput.getText().toString();
        phoneInput = null;
        codeInput = null;
        username = null;
        password = null;
        if (login) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root.removeAllViews();
        LinearLayout bar = row();
        pad(bar, 18, 9);
        bar.setBackgroundColor(WHITE);
        root.addView(bar, FULL, WRAP);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ic_memorykit);
        bar.addView(mark, dp(32), dp(32));
        TextView brand = text("MemoryKit", 20, INK, true);
        pad(brand, 8, 0);
        stretch(bar, brand);
        if (!login && !consentScreen && !enrollmentScreen) {
            Button menu = button("更多", false, () -> {});
            menu.setOnClickListener(
                    v -> {
                        PopupMenu options = new PopupMenu(this, menu);
                        options.getMenu().add("刷新");
                        options.getMenu().add("我的设备");
                        options.getMenu().add("退出登录");
                        options.setOnMenuItemClickListener(
                                item -> {
                                    if ("刷新".contentEquals(item.getTitle())) refresh();
                                    else if ("我的设备".contentEquals(item.getTitle())) {
                                        state.tab = "我的设备";
                                        state.selection = null;
                                        refresh();
                                    } else logout();
                                    return true;
                                });
                        options.show();
                    });
            bar.addView(menu);
        }
        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        root.addView(scroll, FULL, FULL);
        body = column();
        pad(body, 18, 20);
        scroll.addView(body);
        if (offset > 0) {
            ScrollView current = scroll;
            current.post(() -> current.scrollTo(0, offset));
        }
        if (login) {
            loginPage(name);
            return;
        }
        if (state.selection != null) {
            body.addView(button("‹  返回" + state.tab, false, this::goBack), WRAP, WRAP);
            gap(body, 12);
        }
        if (!notice.isEmpty()) {
            TextView banner = text(notice, 14, error ? 0xff7f302f : GREEN, false);
            pad(banner, 12, 8);
            banner.setBackground(shape(error ? 0xfff8e7e1 : LIGHT, 9, false));
            banner.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            body.addView(banner);
            gap(body, 8);
        }
        if (error) {
            body.addView(button("重新获取权限", false, this::refresh), WRAP, WRAP);
            gap(body, 8);
        }
        if (consentScreen) {
            consentPage();
            return;
        }
        if (enrollmentScreen) {
            enrollmentPage();
            return;
        }
        if ("我的设备".equals(state.tab)) {
            devicePage();
            return;
        }
        if (directory == null) return;
        if (state.selection == null) overview();
        else details();
    }

    private void consentPage() {
        body.addView(text("记忆访问申请", 28, INK, true));
        gap(body, 12);
        if (request == null) return;
        LinearLayout c = card();
        c.addView(
                text(
                        request.optString("agentName") + " · " + request.optString("agentId"),
                        20,
                        INK,
                        true));
        gap(c, 12);
        c.addView(text("助手说明的用途", 14, MUTED, true));
        c.addView(text(request.optString("purpose"), 16, INK, false));
        gap(c, 8);
        if (!"pending".equals(request.optString("status"))) {
            String status = request.optString("status");
            c.addView(
                    text(
                            "expired".equals(status)
                                    ? "申请已过期"
                                    : "approved".equals(status) ? "这份申请已获批准" : "这份申请已被拒绝",
                            17,
                            INK,
                            true));
            c.addView(button("返回助手", false, () -> finishConsent(status)));
            return;
        }
        LinearLayout rights = card();
        String category = request.optString("typeName");
        rights.addView(text(category, 20, INK, true));
        rights.addView(text("勾选允许的操作。稍后可在授权中心撤销。", 14, MUTED, false));
        java.util.Map<String, CheckBox> boxes = new java.util.LinkedHashMap<>();
        JSONArray operations = request.optJSONArray("operations");
        for (int i = 0; i < operations.length(); i++) {
            String op = operations.optString(i);
            CheckBox box = new CheckBox(this);
            box.setText(("read".equals(op) ? "读取" : "写入") + category);
            box.setTextColor(INK);
            box.setEnabled(!busy && verified);
            box.setFilterTouchesWhenObscured(true);
            rights.addView(box);
            boxes.put(op, box);
        }
        Button allow =
                button(
                        "允许所选权限",
                        true,
                        () -> {
                            JSONArray selected = new JSONArray();
                            boxes.forEach(
                                    (op, box) -> {
                                        if (box.isChecked()) selected.put(op);
                                    });
                            if (selected.length() > 0) decide(selected);
                        });
        allow.setEnabled(false);
        allow.setFilterTouchesWhenObscured(true);
        for (CheckBox box : boxes.values())
            box.setOnCheckedChangeListener(
                    (v, checked) ->
                            allow.setEnabled(
                                    verified
                                            && !busy
                                            && boxes.values().stream()
                                                    .anyMatch(CheckBox::isChecked)));
        rights.addView(allow);
        gap(rights, 8);
        Button deny = button("拒绝申请", false, () -> decide(new JSONArray()));
        deny.setEnabled(verified && !busy);
        deny.setFilterTouchesWhenObscured(true);
        rights.addView(deny);
    }

    private void enrollmentPage() {
        boolean writer = "agent-a".equals(enrollment.optString("agent_id"));
        String name = writer ? "游记手帐" : "周末路书";
        body.addView(text("连接" + name, 28, INK, true));
        gap(body, 12);
        LinearLayout card = card();
        card.addView(text("出行偏好", 21, INK, true));
        gap(card, 8);
        card.addView(text(writer ? "保存随记时，记住你明确表达的出行习惯。" : "规划行程时，参考你已记下的出行习惯。", 16, INK, false));
        gap(card, 8);
        card.addView(text("首次允许后可自动使用，你可以随时撤销。", 14, MUTED, false));
        card.addView(text("该助手会通过 BigModel 处理文字，MemoryKit 保存加密记忆。", 13, MUTED, false));
        CheckBox allow = new CheckBox(this);
        allow.setText(writer ? "写入出行偏好" : "读取出行偏好");
        allow.setTextColor(INK);
        allow.setEnabled(verified && !busy);
        allow.setFilterTouchesWhenObscured(true);
        card.addView(allow);
        Button connect =
                button(
                        "允许并连接",
                        true,
                        () -> {
                            MemoryService api = state.api;
                            String token = state.token;
                            run(
                                    () ->
                                            api.enroll(
                                                    token,
                                                    enrollment.getString("agent_id"),
                                                    enrollment.getString("install_id"),
                                                    enrollment.getString("box")),
                                    result -> {
                                        setResult(
                                                RESULT_OK,
                                                new android.content.Intent()
                                                        .putExtra(
                                                                "install_id",
                                                                enrollment.optString("install_id"))
                                                        .putExtra(
                                                                "claim", result.optString("claim"))
                                                        .putExtra(
                                                                "user_id",
                                                                result.optString("userId")));
                                        finish();
                                    });
                        });
        connect.setEnabled(false);
        connect.setFilterTouchesWhenObscured(true);
        allow.setOnCheckedChangeListener(
                (v, checked) -> connect.setEnabled(checked && verified && !busy));
        card.addView(connect);
        card.addView(button("暂不连接", false, this::finish));
    }

    private void devicePage() {
        body.addView(
                button(
                        "‹  返回记忆类别",
                        false,
                        () -> {
                            state.tab = "记忆类别";
                            refresh();
                        }));
        gap(body, 12);
        body.addView(text("我的设备", 28, INK, true));
        gap(body, 12);
        for (JSONObject device : rows(devices)) {
            LinearLayout c = card();
            String label = device.optString("label");
            c.addView(text(label + (device.optBoolean("current") ? " · 当前设备" : ""), 19, INK, true));
            boolean active = device.optInt("active") == 1;
            c.addView(text(active ? "已安全登记" : "已移除", 14, MUTED, false));
            if (active)
                c.addView(
                        button(
                                "移除设备",
                                false,
                                () ->
                                        new AlertDialog.Builder(this)
                                                .setTitle("移除这个设备？")
                                                .setMessage("该设备和通过它连接的助手将立即失去访问权限。")
                                                .setNegativeButton("取消", null)
                                                .setPositiveButton(
                                                        "移除",
                                                        (dialog, which) -> {
                                                            MemoryService api = state.api;
                                                            String token = state.token;
                                                            run(
                                                                    () ->
                                                                            api.removeDevice(
                                                                                    token,
                                                                                    device
                                                                                            .getString(
                                                                                                    "id")),
                                                                    result -> {
                                                                        if (result.optBoolean(
                                                                                "current")) {
                                                                            reset();
                                                                            notice =
                                                                                    "此设备已移除，请重新验证手机号。";
                                                                        } else
                                                                            main.post(
                                                                                    this::refresh);
                                                                    });
                                                        })
                                                .show()));
        }
    }

    private void decide(JSONArray approved) {
        MemoryService api = state.api;
        String token = state.token;
        run(
                () -> api.decide(token, requestId, approved),
                r -> finishConsent(r.optString("status")));
    }

    private void finishConsent(String status) {
        setResult(
                RESULT_OK,
                new android.content.Intent()
                        .putExtra("request_id", requestId)
                        .putExtra("status", status));
        finish();
    }

    private void loginPage(String name) {
        body.addView(
                text(
                        consentScreen || enrollmentScreen ? "登录后继续授权" : "登录 MemoryKit",
                        28,
                        INK,
                        true));
        gap(body, 14);
        LinearLayout c = card();
        if (!state.accountMode) {
            phoneInput = field(c, "手机号", false);
            phoneInput.setInputType(InputType.TYPE_CLASS_PHONE);
            phoneInput.setText(state.phone);
            phoneInput.setAutofillHints(View.AUTOFILL_HINT_PHONE);
            gap(c, 10);
            c.addView(button("获取验证码", false, this::sendCode));
            gap(c, 10);
            codeInput = field(c, "短信验证码", false);
            codeInput.setInputType(InputType.TYPE_CLASS_NUMBER);
            codeInput.setAutofillHints("smsOTPCode");
            codeInput.setFilters(
                    new android.text.InputFilter[] {new android.text.InputFilter.LengthFilter(6)});
            gap(c, 14);
            signIn = button(busy ? "正在验证…" : "登录", true, this::login);
            c.addView(signIn);
            gap(c, 10);
            c.addView(text("首次验证手机号后自动创建账号，设备会安全登记。", 13, MUTED, false));
            c.addView(
                    button(
                            "使用已有账号",
                            false,
                            () -> {
                                state.accountMode = true;
                                notice = "";
                                render();
                            }));
            if (!notice.isEmpty()) {
                gap(c, 8);
                c.addView(text(notice, 14, error ? 0xff883b34 : MUTED, false));
            }
            return;
        }
        username = field(c, "用户名", false);
        username.setText(name);
        gap(c, 12);
        password = field(c, "密码", true);
        gap(c, 14);
        password.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        password.setOnEditorActionListener(
                (v, action, event) -> {
                    if (action != android.view.inputmethod.EditorInfo.IME_ACTION_DONE) return false;
                    login();
                    return true;
                });
        signIn = button("登录", true, this::login);
        c.addView(signIn);
        c.addView(
                button(
                        "使用手机验证码",
                        false,
                        () -> {
                            state.accountMode = false;
                            notice = "";
                            render();
                        }));
        if (!notice.isEmpty()) {
            gap(c, 10);
            c.addView(text(notice, 14, error ? 0xff883b34 : MUTED, false));
        }
    }

    private EditText field(LinearLayout c, String label, boolean isPassword) {
        TextView name = text(label, 14, MUTED, true);
        c.addView(name);
        EditText edit = new EditText(this);
        edit.setSingleLine();
        edit.setTextSize(16);
        edit.setTextColor(INK);
        edit.setInputType(
                InputType.TYPE_CLASS_TEXT
                        | (isPassword
                                ? InputType.TYPE_TEXT_VARIATION_PASSWORD
                                : InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS));
        edit.setSaveEnabled(false);
        edit.setAutofillHints(
                isPassword ? View.AUTOFILL_HINT_PASSWORD : View.AUTOFILL_HINT_USERNAME);
        edit.setId(
                "手机号".equals(label)
                        ? R.id.owner_phone
                        : "短信验证码".equals(label)
                                ? R.id.owner_code
                                : isPassword ? R.id.owner_password : R.id.owner_username);
        name.setLabelFor(edit.getId());
        edit.setContentDescription(label);
        edit.setEnabled(!busy);
        c.addView(edit);
        return edit;
    }

    private interface Work<T> {
        T run() throws Exception;
    }

    private interface Result<T> {
        void apply(T result);
    }

    private <T> void run(Work<T> work, Result<T> success) {
        if (busy) return;
        busy = true;
        error = false;
        if (state.token != null) notice = "正在与服务同步…";
        render();
        NETWORK.execute(
                () -> {
                    try {
                        T result = work.run();
                        runOnUiThread(
                                () -> {
                                    if (isFinishing() || isDestroyed()) return;
                                    busy = false;
                                    error = false;
                                    notice = "";
                                    success.apply(result);
                                    render();
                                    scheduleExpiry();
                                });
                    } catch (Exception e) {
                        runOnUiThread(
                                () -> {
                                    if (isFinishing() || isDestroyed()) return;
                                    busy = false;
                                    verified = false;
                                    error = true;
                                    if (e instanceof MemoryService.Failure) {
                                        MemoryService.Failure failure = (MemoryService.Failure) e;
                                        if (failure.status == 401) reset();
                                        notice = failure.getMessage();
                                    } else notice = "无法与服务同步，请检查网络连接后重试。";
                                    render();
                                });
                    }
                });
    }

    private void login() {
        if (busy) return;
        if (!state.accountMode) {
            phoneLogin();
            return;
        }
        String name = username.getText().toString().trim();
        String pass = password.getText().toString();
        if (name.isEmpty()) {
            username.setError("请输入用户名");
            return;
        }
        if (pass.isEmpty()) {
            password.setError("请输入密码");
            return;
        }
        ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(password.getWindowToken(), 0);
        username.setEnabled(false);
        password.setEnabled(false);
        signIn.setEnabled(false);
        signIn.setText("正在登录…");
        run(
                () -> state.api.login(name, pass),
                token -> {
                    android.view.autofill.AutofillManager autofill =
                            getSystemService(android.view.autofill.AutofillManager.class);
                    if (autofill != null) autofill.commit();
                    state.token = token;
                    ownerToken = token;
                    LoginSession.save(this, token);
                    getSharedPreferences("login", MODE_PRIVATE)
                            .edit()
                            .putString("username", name)
                            .apply();
                    main.post(this::refresh);
                });
    }

    private void sendCode() {
        if (busy) return;
        String phone = phoneInput.getText().toString().trim();
        if (!phone.matches("1[3-9][0-9]{9}")) {
            phoneInput.setError("请输入正确的手机号");
            return;
        }
        state.phone = phone;
        notice = "正在发送验证码…";
        run(
                () -> state.api.sendCode(phone),
                result -> {
                    state.challenge = result.optString("challenge");
                    state.challengePhone = phone;
                    notice = "验证码已发送，请在五分钟内登录。";
                });
    }

    private void phoneLogin() {
        String code = codeInput.getText().toString().trim(),
                phone = phoneInput.getText().toString().trim();
        if (state.challenge == null || !phone.equals(state.challengePhone)) {
            phoneInput.setError("请先为这个手机号获取验证码");
            return;
        }
        if (!code.matches("[0-9]{6}")) {
            codeInput.setError("请输入六位验证码");
            return;
        }
        ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(codeInput.getWindowToken(), 0);
        notice = "正在验证并登记设备…";
        run(
                () -> state.api.verifyPhone(state.challenge, code),
                result -> {
                    state.token = result.optString("token");
                    ownerToken = state.token;
                    LoginSession.save(this, state.token);
                    state.phone = "";
                    state.challenge = null;
                    state.challengePhone = null;
                    phoneInput = null;
                    codeInput = null;
                    main.post(this::refresh);
                });
    }

    private void reset() {
        if (state.token != null && state.token.equals(ownerToken)) {
            ownerToken = null;
            LoginSession.clear(this);
        }
        request = null;
        state.token = null;
        state.selection = null;
        state.tab = "记忆类别";
        directory = null;
        events = new JSONArray();
        main.removeCallbacks(expiration);
        verified = false;
    }

    private void logout() {
        MemoryService api = state.api;
        String token = state.token;
        reset();
        notice = "已退出登录";
        error = false;
        render();
        NETWORK.execute(
                () -> {
                    try {
                        api.logout(token);
                    } catch (Exception ignored) {
                        /* Server sessions expire. */
                    }
                });
    }

    private void refresh() {
        if (state.token == null || busy) return;
        MemoryService api = state.api;
        String token = state.token;
        if (enrollmentScreen) {
            run(
                    () -> {
                        try {
                            return api.devices(token);
                        } catch (MemoryService.Failure failure) {
                            if (failure.status == 404)
                                throw new MemoryService.Failure(401, "请使用手机号登录后连接助手。");
                            throw failure;
                        }
                    },
                    result -> {
                        devices = result;
                        verified = true;
                    });
            return;
        }
        if ("我的设备".equals(state.tab)) {
            run(
                    () -> api.devices(token),
                    result -> {
                        devices = result;
                        verified = true;
                    });
            return;
        }
        if (consentScreen) {
            run(
                    () -> api.authorization(token, requestId),
                    r -> {
                        request = r;
                        verified = true;
                    });
            return;
        }
        if ("活动记录".equals(state.tab)) {
            run(
                    () -> new Snapshot(api.directory(token), api.audit(token)),
                    recent -> {
                        directory = recent.directory;
                        events = recent.events;
                        verified = true;
                    });
        } else
            run(
                    () -> api.directory(token),
                    catalog -> {
                        directory = catalog;
                        verified = true;
                    });
    }

    private static final class Snapshot {
        final MemoryService.Directory directory;
        final JSONArray events;

        Snapshot(MemoryService.Directory directory, JSONArray events) {
            this.directory = directory;
            this.events = events;
        }
    }

    private void scheduleExpiry() {
        main.removeCallbacks(expiration);
        if (!resumed || !verified || directory == null) return;
        long now = System.currentTimeMillis(), earliest = Long.MAX_VALUE;
        for (JSONObject a : rows(directory.agents))
            for (JSONObject g : rows(a.optJSONArray("grants"))) {
                if (!g.isNull("expiresAt")) {
                    long at = Instant.parse(g.optString("expiresAt")).toEpochMilli();
                    if (at > now) earliest = Math.min(earliest, at);
                }
            }
        if (earliest != Long.MAX_VALUE) main.postDelayed(expiration, earliest - now + 1);
    }

    private static List<JSONObject> rows(JSONArray array) {
        List<JSONObject> out = new ArrayList<>();
        if (array != null)
            for (int i = 0; i < array.length(); i++) {
                JSONObject row = array.optJSONObject(i);
                if (row != null) out.add(row);
            }
        return out;
    }

    private static JSONObject find(JSONArray list, String key, String id) {
        for (JSONObject item : rows(list)) if (id.equals(item.optString(key))) return item;
        return null;
    }

    private static boolean active(JSONObject g) {
        return g != null
                && (g.optBoolean("read") || g.optBoolean("write"))
                && (g.isNull("expiresAt")
                        || Instant.parse(g.optString("expiresAt")).isAfter(Instant.now()));
    }

    private static JSONObject grant(JSONObject agent, JSONObject type) {
        return find(agent.optJSONArray("grants"), "type", type.optString("id"));
    }

    private void overview() {
        body.addView(text("我的记忆授权", 29, INK, true));
        gap(body, 12);
        int shared = 0, connected = 0;
        for (JSONObject type : rows(directory.types)) if (agentCount(type) > 0) shared++;
        for (JSONObject agent : rows(directory.agents)) if (typeCount(agent) > 0) connected++;
        TextView totals =
                text(shared + " 类记忆已共享     /     " + connected + " 位助手已授权", 16, WHITE, true);
        pad(totals, 16, 15);
        totals.setBackground(shape(0xff193f36, 15, false));
        body.addView(totals);
        gap(body, 14);
        LinearLayout tabs = row();
        body.addView(tabs);
        for (String title : new String[] {"记忆类别", "已注册助手", "活动记录"}) {
            Button b =
                    button(
                            title,
                            title.equals(state.tab),
                            () -> {
                                state.tab = title;
                                state.selection = null;
                                verified = false;
                                refresh();
                            });
            tabs.addView(b, new LinearLayout.LayoutParams(0, WRAP, 1));
        }
        gap(body, 16);
        if ("活动记录".equals(state.tab)) {
            activityList();
            return;
        }
        if ("已注册助手".equals(state.tab)) {
            for (JSONObject a : rows(directory.agents)) entry(a, typeCount(a) + " 类记忆已授权");
        } else {
            List<JSONObject> items = rows(directory.types);
            items.sort(
                    (a, b) ->
                            Boolean.compare(
                                    !a.optString("category").equals("preference"),
                                    !b.optString("category").equals("preference")));
            for (JSONObject t : items) {
                int n = agentCount(t);
                entry(t, n == 0 ? "尚未共享" : n + " 位助手已获授权");
            }
        }
    }

    private int agentCount(JSONObject type) {
        int n = 0;
        for (JSONObject a : rows(directory.agents)) if (active(grant(a, type))) n++;
        return n;
    }

    private int typeCount(JSONObject agent) {
        int n = 0;
        for (JSONObject g : rows(agent.optJSONArray("grants"))) if (active(g)) n++;
        return n;
    }

    private void entry(JSONObject obj, String status) {
        LinearLayout c = card();
        LinearLayout line = row();
        c.addView(line);
        stretch(line, text(obj.optString("name"), 18, INK, true));
        line.addView(text(status + "   ›", 13, MUTED, false));
        c.setEnabled(!busy);
        c.setFocusable(true);
        c.setOnClickListener(
                v -> {
                    if (!busy) {
                        state.selection = obj.optString("id");
                        notice = "";
                        render();
                    }
                });
    }

    private void details() {
        boolean byType = "记忆类别".equals(state.tab);
        JSONObject selected =
                find(byType ? directory.types : directory.agents, "id", state.selection);
        if (selected == null) {
            state.selection = null;
            overview();
            return;
        }
        body.addView(text(selected.optString("name"), 28, INK, true));
        gap(body, 4);
        body.addView(
                text(
                        byType ? selected.optString("description") : selected.optString("id"),
                        15,
                        MUTED,
                        false));
        gap(body, 15);
        if (byType) {
            for (JSONObject a : rows(directory.agents))
                permissions(a, selected, a.optString("name"));
        } else {
            Button all =
                    button(
                            "撤销该助手的全部授权",
                            false,
                            () ->
                                    new AlertDialog.Builder(this)
                                            .setTitle("撤销全部授权？")
                                            .setMessage(
                                                    selected.optString("name")
                                                            + " 将失去所有类别的读取和写入权限。")
                                            .setNegativeButton("取消", null)
                                            .setPositiveButton(
                                                    "撤销",
                                                    (d, w) -> {
                                                        String token = state.token;
                                                        MemoryService api = state.api;
                                                        run(
                                                                () -> {
                                                                    api.revoke(
                                                                            token,
                                                                            selected.getString(
                                                                                    "id"));
                                                                    return api.directory(token);
                                                                },
                                                                fresh -> {
                                                                    directory = fresh;
                                                                    verified = true;
                                                                    notice = "已撤销该助手的全部授权";
                                                                });
                                                    })
                                            .show());
            all.setEnabled(!busy && verified && typeCount(selected) > 0);
            body.addView(all);
            gap(body, 12);
            for (JSONObject t : rows(directory.types))
                permissions(selected, t, t.optString("name"));
        }
    }

    private void permissions(JSONObject agent, JSONObject type, String title) {
        JSONObject g = grant(agent, type);
        boolean active = active(g);
        boolean read = active && g.optBoolean("read"), write = active && g.optBoolean("write");
        LinearLayout c = card();
        LinearLayout head = row();
        c.addView(head);
        stretch(head, text(title, 20, INK, true));
        TextView badge =
                text(read && write ? "可读写" : read ? "只读" : write ? "只写" : "未授权", 13, GREEN, true);
        pad(badge, 10, 3);
        badge.setBackground(shape(LIGHT, 12, false));
        head.addView(badge);
        gap(c, 6);
        toggle(c, agent, type, g, "read", read);
        toggle(c, agent, type, g, "write", write);
        if (active && !g.isNull("expiresAt"))
            c.addView(
                    text(
                            "有效至 " + TIME.format(Instant.parse(g.optString("expiresAt"))),
                            13,
                            MUTED,
                            false));
    }

    private void toggle(
            LinearLayout c,
            JSONObject agent,
            JSONObject type,
            JSONObject previous,
            String op,
            boolean value) {
        String action = op.equals("read") ? "读取" : "写入";
        Switch s = new Switch(this);
        s.setText(op.equals("read") ? R.string.allow_read : R.string.allow_write);
        s.setTextColor(INK);
        s.setTextSize(16);
        s.setMinHeight(dp(51));
        s.setSwitchMinWidth(dp(44));
        s.setChecked(value);
        s.setContentDescription(
                agent.optString("name") + " " + action + " " + type.optString("name"));
        s.setEnabled(!busy && verified);
        c.addView(s);
        s.setOnCheckedChangeListener(
                (b, enabled) -> {
                    String token = state.token;
                    MemoryService api = state.api;
                    run(
                            () -> {
                                api.change(
                                        token,
                                        agent.getString("id"),
                                        type.getString("id"),
                                        op,
                                        enabled,
                                        previous);
                                return api.directory(token);
                            },
                            fresh -> {
                                directory = fresh;
                                verified = true;
                                notice =
                                        (enabled ? "已允许 " : "已关闭 ")
                                                + agent.optString("name")
                                                + " "
                                                + action
                                                + "「"
                                                + type.optString("name")
                                                + "」";
                            });
                });
    }

    private void activityList() {
        if (events.length() == 0) body.addView(text("暂无活动记录", 16, MUTED, false));
        for (int i = events.length() - 1; i >= 0; i--) {
            JSONObject e = events.optJSONObject(i);
            if (e == null) continue;
            JSONObject a = find(directory.agents, "id", e.optString("agentId"));
            JSONObject t = find(directory.types, "id", e.optString("type"));
            String action = e.optString("action");
            switch (action) {
                case "grant":
                    action = "更新授权";
                    break;
                case "read":
                    action = "读取记忆";
                    break;
                case "write":
                    action = "写入记忆";
                    break;
                case "list":
                    action = "查询记忆";
                    break;
                case "revoke_agent":
                    action = "撤销全部授权";
                    break;
                case "revoke":
                    action = "撤销授权";
                    break;
                case "delete":
                    action = "删除记忆";
                    break;
            }
            LinearLayout c = card();
            c.addView(
                    text(
                            (a == null ? e.optString("agentId") : a.optString("name"))
                                    + " · "
                                    + action,
                            16,
                            INK,
                            true));
            String outcome =
                    "OK".equals(e.optString("result"))
                            ? "成功"
                            : "DENIED".equals(e.optString("result")) ? "已拒绝" : "无变更";
            c.addView(
                    text(
                            (t == null ? "" : t.optString("name") + " · ")
                                    + outcome
                                    + " · "
                                    + TIME.format(Instant.parse(e.optString("at"))),
                            13,
                            MUTED,
                            false));
        }
    }
}
