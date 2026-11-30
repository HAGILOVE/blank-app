package com.warps.note;

import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.common.MlKitException;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognition;
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModel;
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModelIdentifier;
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizer;
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizerOptions;
import com.google.mlkit.vision.digitalink.recognition.Ink;
import com.google.mlkit.vision.digitalink.common.RecognitionCandidate;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import org.json.JSONArray;

/**
 * On-device recognition for WARPS Note:
 *  - ocrImage:        ML Kit Text Recognition v2 (Korean model also reads Latin script)
 *  - ensureInkModel / recognizeInk: ML Kit Digital Ink Recognition (handwriting -> text)
 *  - share intake:    images/text sent with Android "Share" are forwarded to JS ("shareReceived")
 */
@CapacitorPlugin(name = "WarpsNative")
public class WarpsNativePlugin extends Plugin {

    private TextRecognizer textRecognizer;
    private JSObject pendingShare;

    // ---------------- OCR ----------------
    @PluginMethod
    public void ocrImage(PluginCall call) {
        String b64 = call.getString("base64");
        if (b64 == null) { call.reject("base64 image required"); return; }
        Bitmap bmp;
        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (Exception e) { call.reject("이미지를 읽을 수 없습니다: " + e.getMessage()); return; }
        if (bmp == null) { call.reject("이미지를 읽을 수 없습니다"); return; }
        if (textRecognizer == null) textRecognizer = TextRecognition.getClient(new KoreanTextRecognizerOptions.Builder().build());
        final int w = bmp.getWidth(), h = bmp.getHeight();
        textRecognizer.process(InputImage.fromBitmap(bmp, 0))
            .addOnSuccessListener(text -> {
                JSObject res = new JSObject();
                res.put("text", text.getText());
                res.put("width", w);
                res.put("height", h);
                JSArray blocks = new JSArray();
                for (Text.TextBlock block : text.getTextBlocks()) {
                    JSObject b = new JSObject();
                    b.put("text", block.getText());
                    b.put("box", box(block.getBoundingBox()));
                    JSArray lines = new JSArray();
                    for (Text.Line line : block.getLines()) {
                        JSObject l = new JSObject();
                        l.put("text", line.getText());
                        l.put("box", box(line.getBoundingBox()));
                        lines.put(l);
                    }
                    b.put("lines", lines);
                    blocks.put(b);
                }
                res.put("blocks", blocks);
                call.resolve(res);
            })
            .addOnFailureListener(e -> call.reject("OCR 실패: " + e.getMessage()));
    }

    private JSArray box(Rect r) {
        JSArray a = new JSArray();
        if (r == null) { a.put(0); a.put(0); a.put(0); a.put(0); return a; }
        a.put(r.left); a.put(r.top); a.put(r.right); a.put(r.bottom);
        return a;
    }

    // ---------------- Digital Ink ----------------
    private DigitalInkRecognitionModel modelFor(String lang) throws MlKitException {
        DigitalInkRecognitionModelIdentifier id = DigitalInkRecognitionModelIdentifier.fromLanguageTag(lang);
        if (id == null) throw new MlKitException("지원하지 않는 언어: " + lang, MlKitException.INVALID_ARGUMENT);
        return DigitalInkRecognitionModel.builder(id).build();
    }

    @PluginMethod
    public void ensureInkModel(PluginCall call) {
        String lang = call.getString("lang", "ko");
        final DigitalInkRecognitionModel model;
        try { model = modelFor(lang); } catch (MlKitException e) { call.reject(e.getMessage()); return; }
        RemoteModelManager mm = RemoteModelManager.getInstance();
        mm.isModelDownloaded(model).addOnSuccessListener(ok -> {
            if (Boolean.TRUE.equals(ok)) { JSObject r = new JSObject(); r.put("downloaded", true); call.resolve(r); return; }
            mm.download(model, new DownloadConditions.Builder().build())
                .addOnSuccessListener(v -> { JSObject r = new JSObject(); r.put("downloaded", true); call.resolve(r); })
                .addOnFailureListener(e -> call.reject("손글씨 언어 모델 다운로드 실패 (인터넷 연결 확인): " + e.getMessage()));
        }).addOnFailureListener(e -> call.reject(e.getMessage()));
    }

    @PluginMethod
    public void recognizeInk(PluginCall call) {
        String lang = call.getString("lang", "ko");
        JSArray strokes = call.getArray("strokes");
        if (strokes == null || strokes.length() == 0) { call.reject("strokes required"); return; }
        final DigitalInkRecognitionModel model;
        try { model = modelFor(lang); } catch (MlKitException e) { call.reject(e.getMessage()); return; }
        Ink.Builder inkBuilder = Ink.builder();
        try {
            for (int i = 0; i < strokes.length(); i++) {
                JSONArray pts = strokes.getJSONArray(i);
                Ink.Stroke.Builder sb = Ink.Stroke.builder();
                for (int j = 0; j < pts.length(); j++) {
                    JSONArray p = pts.getJSONArray(j);
                    sb.addPoint(Ink.Point.create((float) p.getDouble(0), (float) p.getDouble(1), p.getLong(2)));
                }
                inkBuilder.addStroke(sb.build());
            }
        } catch (Exception e) { call.reject("잘못된 획 데이터: " + e.getMessage()); return; }
        DigitalInkRecognizer recognizer = DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(model).build());
        recognizer.recognize(inkBuilder.build())
            .addOnSuccessListener(result -> {
                JSArray cands = new JSArray();
                for (RecognitionCandidate c : result.getCandidates()) {
                    JSObject o = new JSObject();
                    o.put("text", c.getText());
                    if (c.getScore() != null) o.put("score", c.getScore());
                    cands.put(o);
                }
                JSObject res = new JSObject();
                res.put("candidates", cands);
                recognizer.close();
                call.resolve(res);
            })
            .addOnFailureListener(e -> { recognizer.close(); call.reject("손글씨 인식 실패: " + e.getMessage()); });
    }

    // ---------------- Share intake ----------------
    void handleShareIntent(Intent intent) {
        try {
            String type = intent.getType();
            JSObject data = new JSObject();
            if (type != null && type.startsWith("image/")) {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri == null) return;
                try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                    if (in == null) return;
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384]; int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    data.put("kind", "image");
                    data.put("mimeType", type);
                    data.put("base64", Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
                }
            } else if (type != null && type.startsWith("text/")) {
                String text = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (text == null) return;
                data.put("kind", "text");
                data.put("text", text);
                String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
                if (subject != null) data.put("subject", subject);
            } else return;
            if (hasListeners("shareReceived")) notifyListeners("shareReceived", data, false);
            else pendingShare = data; // app still starting: JS fetches it with getPendingShare()
            intent.setAction(Intent.ACTION_MAIN); // don't re-handle on rotation
        } catch (Exception e) {
            android.util.Log.e("WARPS", "share intake failed", e);
        }
    }

    // JS asks for a share that arrived before its listener was attached (cold start)
    @PluginMethod
    public void getPendingShare(PluginCall call) {
        JSObject r = pendingShare != null ? pendingShare : new JSObject();
        pendingShare = null;
        call.resolve(r);
    }
}
