package com.fxp.memorykit.client;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.LinkedHashMap;
import java.util.Map;

/** Per-installation proof key. No hardware identifiers and no exportable private key. */
public final class DeviceIdentity {
    private static final String ALIAS = "memorykit.device.proof.v1";
    private static final int FLAGS = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;

    private static byte[] bytes(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    public static String hash(byte[] value) throws Exception {
        StringBuilder text = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(value))
            text.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
        return text.toString();
    }

    private static synchronized KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(ALIAS)) {
            KeyPairGenerator generator =
                    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            generator.initialize(
                    new KeyGenParameterSpec.Builder(
                                    ALIAS,
                                    KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                            .setDigests(KeyProperties.DIGEST_SHA256)
                            .build());
            generator.generateKeyPair();
        }
        return store;
    }

    public static JSONObject descriptor() throws Exception {
        byte[] key = store().getCertificate(ALIAS).getPublicKey().getEncoded();
        String label = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        if (label.length() > 64) label = label.substring(0, 64);
        return new JSONObject()
                .put("id", hash(key).substring(0, 32))
                .put("key", Base64.encodeToString(key, FLAGS))
                .put("label", label);
    }

    public static Map<String, String> headers(String method, String path, byte[] body, String token)
            throws Exception {
        KeyStore store = store();
        String id = hash(store.getCertificate(ALIAS).getPublicKey().getEncoded()).substring(0, 32);
        byte[] random = new byte[16];
        new SecureRandom().nextBytes(random);
        String nonce = Base64.encodeToString(random, FLAGS),
                time = String.valueOf(System.currentTimeMillis());
        String message =
                String.join(
                        "\n",
                        "memorykit-device-v1",
                        method,
                        path,
                        hash(body),
                        time,
                        nonce,
                        hash(bytes(token == null ? "" : token)));
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign((PrivateKey) store.getKey(ALIAS, null));
        signer.update(bytes(message));
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("X-MK-Device", id);
        headers.put("X-MK-Time", time);
        headers.put("X-MK-Nonce", nonce);
        headers.put("X-MK-Proof", Base64.encodeToString(signer.sign(), FLAGS));
        return headers;
    }
}
