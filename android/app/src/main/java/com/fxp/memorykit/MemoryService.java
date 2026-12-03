package com.fxp.memorykit;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;

final class MemoryService {
    final URI origin;

    MemoryService(String address) {
        URI candidate = URI.create(address.trim()).normalize();
        boolean https = "https".equalsIgnoreCase(candidate.getScheme());
        boolean loopback = "http".equalsIgnoreCase(candidate.getScheme()) && "127.0.0.1".equals(candidate.getHost());
        if ((!https && !loopback) || candidate.getHost() == null || candidate.getUserInfo() != null ||
            candidate.getQuery() != null || candidate.getFragment() != null ||
            !(candidate.getPath().isEmpty() || "/".equals(candidate.getPath()))) {
            throw new IllegalArgumentException("请输入 HTTPS 服务地址，或 USB 回环地址");
        }
        origin = candidate;
    }

    static final class Failure extends IOException {
        final int status;
        Failure(int status, String message) { super(message); this.status = status; }
    }

    private JSONObject request(String path, String method, String token, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) origin.resolve(path).toURL().openConnection();
        try {
            c.setConnectTimeout(7000);
            c.setReadTimeout(10000);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setRequestMethod(method);
            c.setRequestProperty("User-Agent", "MemoryKit-Android/1.2");
            c.setRequestProperty("Accept", "application/json");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setFixedLengthStreamingMode(payload.length);
                try (OutputStream out = c.getOutputStream()) { out.write(payload); }
            }
            int status = c.getResponseCode();
            if (status < 200 || status >= 300) {
                String message = status == 401 ? (token == null ? "用户名或密码不正确" : "登录已过期，请重新登录") :
                    status == 429 ? "尝试次数过多，请稍后再试" :
                    status == 410 ? "申请已过期，请助手重新发起。" :
                    status == 404 ? "找不到这份申请，请助手重新发起。" :
                    status == 409 ? "授权已变更，请核对最新状态后重试。" : "服务请求失败（HTTP " + status + "）";
                throw new Failure(status, message);
            }
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[4096];
                int n;
                while ((n = in.read(chunk)) != -1) out.write(chunk, 0, n);
                return new JSONObject(out.toString("UTF-8"));
            }
        } finally { c.disconnect(); }
    }

    String login(String username, String password) throws Exception {
        return request("/v1/owner/login", "POST", null, new JSONObject().put("username", username).put("password", password)).getString("token");
    }

    static final class Directory {
        final JSONArray types, agents;
        Directory(JSONArray types, JSONArray agents) { this.types = types; this.agents = agents; }
    }

    Directory directory(String token) throws Exception {
        return new Directory(request("/v1/mk/types", "GET", token, null).getJSONArray("types"),
            request("/v1/mk/agents", "GET", token, null).getJSONArray("agents"));
    }

    JSONObject authorization(String token, String id) throws Exception {
        return request("/v1/mk/requests/" + id, "GET", token, null);
    }
    JSONObject decide(String token, String id, JSONArray approved) throws Exception {
        return request("/v1/mk/requests/" + id + "/decision", "POST", token, new JSONObject().put("approved", approved));
    }

    void change(String token, String agent, String type, String op, boolean enabled, JSONObject previous) throws Exception {
        JSONObject patch = new JSONObject().put("agent_id", agent).put("type", type)
            .put("operation", op).put("enabled", enabled)
            .put("if_updated_at", previous == null ? JSONObject.NULL : previous.get("updatedAt"));
        request("/v1/mk/grants", "PATCH", token, patch);
    }

    void revoke(String token, String agent) throws Exception {
        request("/v1/mk/agents/" + android.net.Uri.encode(agent) + "/grants", "DELETE", token, null);
    }
    JSONArray audit(String token) throws Exception {
        return request("/v1/mk/audit?limit=40", "GET", token, null).getJSONArray("items");
    }
    void logout(String token) throws Exception { request("/v1/auth/logout", "POST", token, new JSONObject()); }
}
