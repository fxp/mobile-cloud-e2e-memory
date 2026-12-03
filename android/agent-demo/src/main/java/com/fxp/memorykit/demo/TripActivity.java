package com.fxp.memorykit.demo;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.*;
import com.fxp.memorykit.client.MemoryKit;

// A cloud Agent's mobile frontend. Pairing credentials stay in its backend.
public final class TripActivity extends Activity {
    private static final int CONSENT = 200;
    private String pending;
    private EditText input;
    private TextView status;
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout page = new LinearLayout(this);
        int pad = (int)(20 * getResources().getDisplayMetrics().density);
        page.setPadding(pad, pad, pad, pad);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            page.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
                page.setPadding(pad + bars.left, pad + bars.top, pad + bars.right, pad + bars.bottom);
                return insets;
            });
        }
        page.setOrientation(LinearLayout.VERTICAL);
        page.setFocusableInTouchMode(true);
        TextView title = new TextView(this); title.setText("出行助手"); title.setTextSize(25); page.addView(title);
        TextView info = new TextView(this); info.setText("使用助手服务创建的申请，在 MemoryKit 中选择允许的权限。"); page.addView(info);
        input = new EditText(this); input.setSingleLine(); input.setHint("申请编号"); input.setContentDescription("申请编号");
        input.setSaveEnabled(false);
        pending = saved == null ? getIntent().getStringExtra("request_id") : saved.getString("pending");
        input.setText(pending); page.addView(input);
        Button start = new Button(this); start.setAllCaps(false); start.setText("打开 MemoryKit 授权"); page.addView(start);
        status = new TextView(this); status.setTextSize(18); status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if (saved != null) status.setText(saved.getString("message")); page.addView(status);
        start.setOnClickListener(v -> {
            String id = input.getText().toString().trim();
            if (!id.matches("[0-9a-f]{32}")) { input.setError("请输入服务签发的申请编号"); return; }
            pending = id;
            try { MemoryKit.requestAuthorization(this, id, CONSENT); }
            catch (ActivityNotFoundException e) { status.setText("请先安装 MemoryKit"); }
        });
        setContentView(page);
    }
    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out); out.putString("pending", pending); out.putString("message", status.getText().toString());
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != CONSENT) return;
        input.setText("");
        String decision = MemoryKit.decision(pending, result, data);
        if (decision == null) {
            status.setText("已返回，未收到授权决定"); return;
        }

        status.setText("approved".equals(decision) ? "已返回出行助手 · 用户已批准" :
            "denied".equals(decision) ? "已返回出行助手 · 用户已拒绝" : "已返回出行助手 · 申请已过期");
    }
}
