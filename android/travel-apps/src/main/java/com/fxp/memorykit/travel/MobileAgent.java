package com.fxp.memorykit.travel;

import android.content.Context;
import android.security.keystore.KeyProperties;
import android.security.keystore.KeyProtection;
import android.util.Base64;

import com.fxp.memorykit.client.DeviceIdentity;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class MobileAgent {
    private final Context context;
    private final String role;
    private static final int FLAGS = Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE;

    static final class EnrollmentRequired extends java.io.IOException {}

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
                    .remove("uid")
                    .remove("slot")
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

    boolean enrolled() {
        return context.getSharedPreferences("client", 0).contains("id");
    }

    String userId() {
        return context.getSharedPreferences("client", 0).getString("uid", null);
    }

    private String alias(String name) {
        String slot = context.getSharedPreferences("client", 0).getString("slot", null);
        return slot == null ? name : slot + "." + name;
    }

    JSONObject prepareEnrollment() throws Exception {
        cancelEnrollment();
        byte[] request = new byte[32], response = new byte[32];
        java.security.SecureRandom random = new java.security.SecureRandom();
        random.nextBytes(request);
        random.nextBytes(response);
        try {
            byte[] prefix = bytes(role + "|"), joined = new byte[prefix.length + 64];
            System.arraycopy(prefix, 0, joined, 0, prefix.length);
            System.arraycopy(request, 0, joined, prefix.length, 32);
            System.arraycopy(response, 0, joined, prefix.length + 32, 32);
            String id = DeviceIdentity.hash(joined).substring(0, 32);
            java.util.Arrays.fill(joined, (byte) 0);
            JSONObject content =
                    new JSONObject()
                            .put("v", 1)
                            .put("role", role)
                            .put("id", id)
                            .put("request", encode(request))
                            .put("response", encode(response));
            java.security.PublicKey publicKey =
                    java.security.KeyFactory.getInstance("RSA")
                            .generatePublic(
                                    new java.security.spec.X509EncodedKeySpec(
                                            Base64.decode(
                                                    context.getString(
                                                            R.string.enrollment_public_key),
                                                    Base64.DEFAULT)));
            Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
            rsa.init(
                    Cipher.ENCRYPT_MODE,
                    publicKey,
                    new javax.crypto.spec.OAEPParameterSpec(
                            "SHA-256",
                            "MGF1",
                            java.security.spec.MGF1ParameterSpec.SHA256,
                            new javax.crypto.spec.PSource.PSpecified(
                                    bytes("memorykit-enroll-v1|" + role + "|" + id))));
            String box = encode(rsa.doFinal(bytes(content.toString()))), slot = "mk." + id;
            KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
            keys.load(null);
            for (String name : new String[] {"request", "response"}) {
                KeyProtection protection =
                        new KeyProtection.Builder(
                                        name.equals("request")
                                                ? KeyProperties.PURPOSE_ENCRYPT
                                                : KeyProperties.PURPOSE_DECRYPT)
                                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                                .build();
                keys.setEntry(
                        slot + "." + name,
                        new KeyStore.SecretKeyEntry(
                                new SecretKeySpec(
                                        name.equals("request") ? request : response, "AES")),
                        protection);
            }
            if (!context.getSharedPreferences("client", 0)
                    .edit()
                    .putString("pending_id", id)
                    .putString("pending_box", box)
                    .putString("pending_slot", slot)
                    .commit()) throw new java.io.IOException("Enrollment unavailable");
            return new JSONObject().put("id", id).put("box", box);
        } finally {
            java.util.Arrays.fill(request, (byte) 0);
            java.util.Arrays.fill(response, (byte) 0);
        }
    }

    void cancelEnrollment() {
        android.content.SharedPreferences prefs = context.getSharedPreferences("client", 0);
        String slot = prefs.getString("pending_slot", null);
        try {
            if (slot != null && !slot.equals(prefs.getString("slot", null))) {
                KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
                keys.load(null);
                keys.deleteEntry(slot + ".request");
                keys.deleteEntry(slot + ".response");
            }
        } catch (Exception ignored) {
        }
        prefs.edit().remove("pending_id").remove("pending_box").remove("pending_slot").commit();
    }

    String completeEnrollment(String id, String claim, String expectedUser) throws Exception {
        android.content.SharedPreferences prefs = context.getSharedPreferences("client", 0);
        if (id == null
                || !id.equals(prefs.getString("pending_id", null))
                || claim == null
                || !claim.matches("[A-Za-z0-9_-]{43}")) throw new EnrollmentRequired();
        String box = prefs.getString("pending_box", null),
                slot = prefs.getString("pending_slot", null);
        JSONObject reply =
                post(
                        "/enroll",
                        new JSONObject().put("id", id).put("box", box).put("claim", claim),
                        201);
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        Cipher dec = Cipher.getInstance("AES/GCM/NoPadding");
        dec.init(
                Cipher.DECRYPT_MODE,
                (SecretKey) keys.getKey(slot + ".response", null),
                new GCMParameterSpec(128, decode(reply.getString("iv"))));
        dec.updateAAD(
                bytes(
                        "memorykit-enroll-v1|"
                                + role
                                + "|"
                                + id
                                + "|"
                                + DeviceIdentity.hash(bytes(box))));
        JSONObject result =
                new JSONObject(
                        new String(
                                dec.doFinal(decode(reply.getString("box"))),
                                StandardCharsets.UTF_8));
        String uid = result.optString("userId"), oldSlot = prefs.getString("slot", null);
        if (!result.optBoolean("registered")
                || !uid.matches("u_[a-f0-9]{20}")
                || !uid.equals(expectedUser)) throw new EnrollmentRequired();
        if (!prefs.edit()
                .putString("id", id)
                .putString("uid", uid)
                .putString("slot", slot)
                .remove("pending_id")
                .remove("pending_box")
                .remove("pending_slot")
                .commit()) throw new java.io.IOException("Enrollment unavailable");
        for (String name : new String[] {"request", "response"}) {
            String old = oldSlot == null ? name : oldSlot + "." + name;
            if (!old.equals(slot + "." + name)) keys.deleteEntry(old);
        }
        return uid;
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
        enc.init(Cipher.ENCRYPT_MODE, (SecretKey) keys.getKey(alias("request"), null));
        enc.updateAAD(aad(id, "request"));
        String iv = encode(enc.getIV());
        JSONObject packet =
                new JSONObject()
                        .put("id", id)
                        .put("iv", iv)
                        .put("box", encode(enc.doFinal(bytes(content.toString()))));
        JSONObject box = post("/mobile", packet, 200);
        Cipher dec = Cipher.getInstance("AES/GCM/NoPadding");
        dec.init(
                Cipher.DECRYPT_MODE,
                (SecretKey) keys.getKey(alias("response"), null),
                new GCMParameterSpec(128, decode(box.getString("iv"))));
        dec.updateAAD(aad(id, "response|" + iv));
        return new JSONObject(
                new String(dec.doFinal(decode(box.getString("box"))), StandardCharsets.UTF_8));
    }

    private JSONObject post(String path, JSONObject packet, int expected) throws Exception {
        HttpURLConnection conn =
                (HttpURLConnection)
                        new URL(context.getString(R.string.agent_url) + path).openConnection();
        try {
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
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
            int status = conn.getResponseCode();
            if (status == 401) throw new EnrollmentRequired();
            if (status != expected) throw new java.io.IOException("Agent channel unavailable");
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
            return new JSONObject(response.toString("UTF-8"));
        } finally {
            conn.disconnect();
        }
    }
}
