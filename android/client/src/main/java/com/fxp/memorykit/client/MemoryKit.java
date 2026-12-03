package com.fxp.memorykit.client;

import android.app.Activity;
import android.content.Intent;

/** Android contract for agent frontends. The agent backend issues and verifies the request. */
public final class MemoryKit {
    private MemoryKit() {}
    public static final String ACTION = "com.fxp.memorykit.REQUEST_AUTHORIZATION";
    public static final String REQUEST_ID = "request_id";
    public static final String STATUS = "status";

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

    /** UI notification only. Check current grants through the authenticated MemoryKit service. */
    public static String decision(String expectedId, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null || expectedId == null ||
            !expectedId.equals(data.getStringExtra(REQUEST_ID))) return null;
        String value = data.getStringExtra(STATUS);
        if ("approved".equals(value) || "denied".equals(value) || "expired".equals(value)) return value;
        return null;
    }
}
