package com.fxp.memorykit.client;

import android.app.Activity;
import android.content.Intent;

/** Android contract for agent frontends. The agent backend issues and verifies the request. */
public final class MemoryKit {
    private MemoryKit() {}

    public static final String ACTION = "com.fxp.memorykit.REQUEST_AUTHORIZATION";
    public static final String REQUEST_ID = "request_id";
    public static final String STATUS = "status";
    public static final String ENROLL = "com.fxp.memorykit.ENROLL_AGENT";

    /**
     * Demo Apps share the MemoryKit publisher. Other publishers must pin its signing certificate.
     */
    public static boolean samePublisher(android.content.Context context, String packageName) {
        try {
            android.content.pm.PackageManager pm = context.getPackageManager();
            int flags =
                    android.os.Build.VERSION.SDK_INT >= 28
                            ? android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES
                            : android.content.pm.PackageManager.GET_SIGNATURES;
            android.content.pm.PackageInfo
                    caller = pm.getPackageInfo(context.getPackageName(), flags),
                    target = pm.getPackageInfo(packageName, flags);
            android.content.pm.Signature[] own =
                    android.os.Build.VERSION.SDK_INT >= 28
                            ? caller.signingInfo.getApkContentsSigners()
                            : caller.signatures;
            android.content.pm.Signature[] other =
                    android.os.Build.VERSION.SDK_INT >= 28
                            ? target.signingInfo.getApkContentsSigners()
                            : target.signatures;
            return own.length == 1
                    && other.length == 1
                    && java.util.Arrays.equals(own[0].toByteArray(), other[0].toByteArray());
        } catch (Exception error) {
            return false;
        }
    }

    public static void requestEnrollment(
            Activity caller,
            String kitPackage,
            String role,
            String id,
            String box,
            int requestCode) {
        if (!("agent-a".equals(role) || "agent-b".equals(role))
                || id == null
                || !id.matches("[0-9a-f]{32}")
                || box == null
                || !box.matches("[A-Za-z0-9_-]{512}"))
            throw new IllegalArgumentException("Invalid enrollment");
        if (!samePublisher(caller, kitPackage))
            throw new SecurityException("MemoryKit publisher does not match");
        caller.startActivityForResult(
                new Intent(ENROLL)
                        .setPackage(kitPackage)
                        .putExtra("agent_id", role)
                        .putExtra("install_id", id)
                        .putExtra("box", box),
                requestCode);
    }

    /** Launch with an Activity Result launcher, or use requestAuthorization below. */
    public static Intent authorizationIntent(String requestId) {
        if (requestId == null || !requestId.matches("[0-9a-f]{32}")) {
            throw new IllegalArgumentException("Invalid authorization request ID");
        }
        return new Intent(ACTION).setPackage("com.fxp.memorykit").putExtra(REQUEST_ID, requestId);
    }

    public static void requestAuthorization(Activity caller, String requestId, int requestCode) {
        caller.startActivityForResult(authorizationIntent(requestId), requestCode);
    }

    public static void requestAuthorization(
            Activity caller, String kitPackage, String requestId, int requestCode) {
        if (!samePublisher(caller, kitPackage))
            throw new SecurityException("MemoryKit publisher does not match");
        caller.startActivityForResult(
                authorizationIntent(requestId).setPackage(kitPackage), requestCode);
    }

    /** UI notification only. Check current grants through the authenticated MemoryKit service. */
    public static String decision(String expectedId, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK
                || data == null
                || expectedId == null
                || !expectedId.equals(data.getStringExtra(REQUEST_ID))) return null;
        String value = data.getStringExtra(STATUS);
        if ("approved".equals(value) || "denied".equals(value) || "expired".equals(value))
            return value;
        return null;
    }
}
