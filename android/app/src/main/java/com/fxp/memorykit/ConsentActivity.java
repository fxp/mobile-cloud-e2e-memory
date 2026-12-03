package com.fxp.memorykit;

import android.content.Intent;
import android.net.Uri;
import com.fxp.memorykit.client.MemoryKit;

public final class ConsentActivity extends MainActivity {
    static String requestId(Intent intent) {
        String id = null;
        if (MemoryKit.ACTION.equals(intent.getAction())) {
            id = intent.getStringExtra(MemoryKit.REQUEST_ID);
        } else if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            Uri uri = intent.getData();
            if (uri != null && uri.toString().matches("memorykit://authorize/[0-9a-f]{32}")) id = uri.getLastPathSegment();
        }
        return id != null && id.matches("[0-9a-f]{32}") ? id : null;
    }
}
