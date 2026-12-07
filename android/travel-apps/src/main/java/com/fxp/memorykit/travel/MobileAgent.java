package com.fxp.memorykit.travel;

import android.content.Context;
import android.security.keystore.KeyProperties;
import android.security.keystore.KeyProtection;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;

final class MobileAgent {
    private final Context context;
    private final String role;
    private static final int FLAGS = Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE;

    MobileAgent(Context ctx) {
        context = ctx.getApplicationContext();
        role = ctx.getString(R.string.role);
    }

    private static byte[] bytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] decode(String s) {
        return Base64.decode(s, FLAGS);
    }

    private static String encode(byte[] b) {
        return Base64.encodeToString(b, FLAGS);
    }

    private void installKey(KeyStore store, JSONObject config, String name, int purpose)
            throws Exception {
        KeyProtection protection =
                new KeyProtection.Builder(purpose)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build();
        byte[] raw = decode(config.getString(name));
        try {
            store.setEntry(
                    name, new KeyStore.SecretKeyEntry(new SecretKeySpec(raw, "AES")), protection);
        } finally {
            java.util.Arrays.fill(raw, (byte) 0);
        }
    }

    private String device(KeyStore store) throws Exception {
        File file = new File(context.getFilesDir(), "provision.json");
        if (BuildConfig.DEBUG && file.isFile()) {
            JSONObject config =
                    new JSONObject(
                            new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            if (!role.equals(config.getString("role")))
                throw new IllegalStateException("App enrollment mismatch");
            installKey(store, config, "request", KeyProperties.PURPOSE_ENCRYPT);
            installKey(store, config, "response", KeyProperties.PURPOSE_DECRYPT);
            if (!context.getSharedPreferences("client", 0)
                    .edit()
                    .putString("id", config.getString("id"))
                    .commit()) throw new IllegalStateException("Enrollment unavailable");
            Files.delete(file.toPath());
        }
        String id = context.getSharedPreferences("client", 0).getString("id", null);
        if (id == null) throw new IllegalStateException("设备尚未登记");
        return id;
    }

    void importEnrollment() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        device(store);
    }

    private byte[] aad(String id, String direction) {
        return bytes("memorykit-mobile-v1|" + role + "|" + id + "|" + direction);
    }

    JSONObject call(String path, JSONObject body, String session) throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        String id = device(keys);
        JSONObject content =
                new JSONObject()
                        .put("time", System.currentTimeMillis())
                        .put("path", path)
                        .put("body", body);
        if (session != null) content.put("session", session);
        Cipher enc = Cipher.getInstance("AES/GCM/NoPadding");
        enc.init(Cipher.ENCRYPT_MODE, (SecretKey) keys.getKey("request", null));
        enc.updateAAD(aad(id, "request"));
        String iv = encode(enc.getIV());
        JSONObject packet =
                new JSONObject()
                        .put("id", id)
                        .put("iv", iv)
                        .put("box", encode(enc.doFinal(bytes(content.toString()))));
        HttpsURLConnection conn =
                (HttpsURLConnection)
                        new URL(context.getString(R.string.agent_url) + "/mobile").openConnection();
        try {
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(25000);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            byte[] data = bytes(packet.toString());
            conn.setFixedLengthStreamingMode(data.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(data);
            }
            if (conn.getResponseCode() != 200)
                throw new java.io.IOException("Agent channel unavailable");
            ByteArrayOutputStream response = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] chunk = new byte[4096];
                int count;
                while ((count = in.read(chunk)) != -1) {
                    if (response.size() + count > 512 * 1024)
                        throw new java.io.IOException("Response too large");
                    response.write(chunk, 0, count);
                }
            }
            JSONObject box = new JSONObject(response.toString("UTF-8"));
            Cipher dec = Cipher.getInstance("AES/GCM/NoPadding");
            dec.init(
                    Cipher.DECRYPT_MODE,
                    (SecretKey) keys.getKey("response", null),
                    new GCMParameterSpec(128, decode(box.getString("iv"))));
            dec.updateAAD(aad(id, "response|" + iv));
            return new JSONObject(
                    new String(dec.doFinal(decode(box.getString("box"))), StandardCharsets.UTF_8));
        } finally {
            conn.disconnect();
        }
    }
}
