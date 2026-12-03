package com.fxp.memorykit;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class LoginSession {
    private static final String ALIAS = "memorykit.owner.session";
    private static final String PREF = "owner-session";

    private static KeyStore keys() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    static void save(Context context, String token) {
        try {
            SecretKey key = (SecretKey) keys().getKey(ALIAS, null);
            if (key == null) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
                key = generator.generateKey();
            }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            cipher.updateAAD(context.getString(R.string.service_origin).getBytes(StandardCharsets.UTF_8));
            byte[] bytes = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
            context.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("token", Base64.encodeToString(bytes, Base64.NO_WRAP)).apply();
        } catch (Exception e) { clear(context); } // Current process can still use its authenticated session.
    }

    static String read(Context context) {
        android.content.SharedPreferences prefs = context.getSharedPreferences(PREF, Context.MODE_PRIVATE);
        String value = prefs.getString("token", null);
        if (value == null) return null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, keys().getKey(ALIAS, null), new GCMParameterSpec(128, iv));
            cipher.updateAAD(context.getString(R.string.service_origin).getBytes(StandardCharsets.UTF_8));
            return new String(cipher.doFinal(Base64.decode(value, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) { clear(context); return null; }
    }

    static void clear(Context context) {
        context.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().clear().commit();
    }
}
