package com.fxp.memorykit.travel;

import android.content.Context;

import org.json.JSONObject;
import org.vosk.LibVosk;
import org.vosk.LogLevel;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.RecognitionListener;
import org.vosk.android.SpeechService;

/** In-process recognition. Raw microphone audio is never saved or sent to the network. */
final class VoiceInput implements AutoCloseable {
    interface Listener {
        void onState(boolean listening, String message);

        void onText(String text);
    }

    private final Context context;
    private final Listener listener;
    private Model model;
    private Recognizer recognizer;
    private SpeechService speech;
    private boolean active, loading, closed;
    private int generation;
    private final StringBuilder completed = new StringBuilder();

    VoiceInput(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        LibVosk.setLogLevel(LogLevel.WARNINGS);
    }

    void start() {
        if (closed || active || loading) return;
        active = true;
        completed.setLength(0);
        listener.onState(true, model == null ? "正在准备本机语音识别…" : "正在本机听写，讲完请点「结束口述」。");
        if (model != null) {
            begin();
            return;
        }
        loading = true;
        new Thread(
                        new Runnable() {
                            public void run() {
                                Model value;
                                try {
                                    value = loadModel(context);
                                } catch (Exception error) {
                                    new android.os.Handler(android.os.Looper.getMainLooper())
                                            .post(() -> failed());
                                    return;
                                }
                                new android.os.Handler(android.os.Looper.getMainLooper())
                                        .post(() -> ready(value));
                            }
                        },
                        "memorykit-speech-model")
                .start();
    }

    static synchronized Model loadModel(Context context) throws Exception {
        java.io.File folder = new java.io.File(context.getFilesDir(), "speech/model-cn");
        java.io.File marker = new java.io.File(folder, "uuid");
        String version;
        try (java.io.InputStream in = context.getAssets().open("model-cn/uuid")) {
            java.io.ByteArrayOutputStream data = new java.io.ByteArrayOutputStream();
            byte[] bytes = new byte[256];
            int count;
            while ((count = in.read(bytes)) != -1) data.write(bytes, 0, count);
            version = data.toString("UTF-8");
        }
        if (!marker.isFile()
                || !version.equals(
                        new String(
                                java.nio.file.Files.readAllBytes(marker.toPath()),
                                java.nio.charset.StandardCharsets.UTF_8))) {
            copyAssets(context, "model-cn", folder);
        }
        return new Model(folder.getAbsolutePath());
    }

    private void ready(Model value) {
        loading = false;
        if (closed) {
            value.close();
            return;
        }
        model = value;
        if (active) begin();
    }

    private void failed() {
        loading = false;
        active = false;
        if (!closed) listener.onState(false, "语音模型准备失败，请暂时键盘输入。");
    }

    private static void copyAssets(Context context, String asset, java.io.File dest)
            throws java.io.IOException {
        String[] children = context.getAssets().list(asset);
        if (children != null && children.length > 0) {
            if (!dest.isDirectory() && !dest.mkdirs())
                throw new java.io.IOException("Model directory unavailable");
            // Copy the marker last so interrupted preparation is retried.
            for (String name : children)
                if (!name.equals("uuid"))
                    copyAssets(context, asset + "/" + name, new java.io.File(dest, name));
            for (String name : children)
                if (name.equals("uuid"))
                    copyAssets(context, asset + "/" + name, new java.io.File(dest, name));
        } else {
            try (java.io.InputStream in = context.getAssets().open(asset);
                    java.io.OutputStream out = new java.io.FileOutputStream(dest)) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
            }
        }
    }

    private void begin() {
        final int current = ++generation;
        try {
            recognizer = new Recognizer(model, 16000);
            speech = new SpeechService(recognizer, 16000);
            speech.startListening(
                    new RecognitionListener() {
                        public void onPartialResult(String result) {
                            if (current != generation) return;
                            String partial = field(result, "partial");
                            listener.onText(completed.toString() + partial);
                        }

                        public void onResult(String result) {
                            if (current != generation) return;
                            add(field(result, "text"));
                            listener.onText(completed.toString());
                        }

                        public void onFinalResult(String result) {
                            if (current != generation) return;
                            add(field(result, "text"));
                            listener.onText(completed.toString());
                            release();
                            active = false;
                            listener.onState(
                                    false,
                                    completed.length() == 0
                                            ? "没有听清，请再说一次或手动输入。"
                                            : "口述已转成文字，可以修改后再整理。");
                        }

                        public void onTimeout() {
                            if (current != generation) return;
                            release();
                            active = false;
                            listener.onState(false, "本次口述已结束，可继续补充。");
                        }

                        public void onError(Exception error) {
                            if (current != generation) return;
                            cancel();
                            listener.onState(false, "麦克风暂不可用，请检查权限后重试。");
                        }
                    },
                    120000);
            listener.onState(true, "正在本机听写，讲完请点「结束口述」。");
        } catch (Exception error) {
            release();
            active = false;
            listener.onState(false, "麦克风暂不可用，请检查权限后重试。");
        }
    }

    private String field(String json, String name) {
        try {
            return new JSONObject(json)
                    .optString(name)
                    .replaceAll("(?<=[\\p{IsHan}]) +(?=[\\p{IsHan}])", "")
                    .trim();
        } catch (Exception error) {
            return "";
        }
    }

    private void add(String text) {
        if (!text.isEmpty()) completed.append(text).append("。");
    }

    void stop() {
        if (speech != null) speech.stop();
        else {
            active = false;
            listener.onState(false, "可以继续输入旅途片段。");
        }
    }

    void cancel() {
        ++generation;
        if (speech != null) speech.cancel();
        release();
        active = false;
    }

    private void release() {
        if (speech != null) {
            speech.shutdown();
            speech = null;
        }
        if (recognizer != null) {
            recognizer.close();
            recognizer = null;
        }
    }

    public void close() {
        closed = true;
        cancel();
        if (model != null) {
            model.close();
            model = null;
        }
    }
}
