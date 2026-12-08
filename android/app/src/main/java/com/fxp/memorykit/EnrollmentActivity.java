package com.fxp.memorykit;

import android.content.Intent;

import com.fxp.memorykit.client.MemoryKit;

import org.json.JSONObject;

public final class EnrollmentActivity extends MainActivity {
    static JSONObject validated(MainActivity activity) {
        try {
            Intent intent = activity.getIntent();
            String role = intent.getStringExtra("agent_id");
            String caller = activity.getCallingPackage(),
                    id = intent.getStringExtra("install_id"),
                    box = intent.getStringExtra("box");
            String expected =
                    "agent-a".equals(role)
                            ? activity.getString(R.string.writer_package)
                            : "agent-b".equals(role)
                                    ? activity.getString(R.string.planner_package)
                                    : null;
            if (!MemoryKit.ENROLL.equals(intent.getAction())
                    || expected == null
                    || !expected.equals(caller)
                    || !MemoryKit.samePublisher(activity, caller)
                    || id == null
                    || !id.matches("[0-9a-f]{32}")
                    || box == null
                    || !box.matches("[A-Za-z0-9_-]{512}")) return null;
            return new JSONObject().put("agent_id", role).put("install_id", id).put("box", box);
        } catch (Exception error) {
            return null;
        }
    }
}
