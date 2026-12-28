package com.yyex.jianji;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Use Android's document picker; no broad storage permission is needed. */
@CapacitorPlugin(name = "LedgerFiles")
public class LedgerFilesPlugin extends Plugin {
    private static final int LIMIT = 2 * 1024 * 1024;
    private boolean picking = false;
    @PluginMethod
    public void save(PluginCall call) {
        if (picking) { call.reject("请先完成当前文件操作"); return; }
        String content = call.getString("content", "");
        if (content.isEmpty() || content.getBytes(StandardCharsets.UTF_8).length > LIMIT) { call.reject("备份为空或超过 2 MB"); return; }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, "简记备份-" + System.currentTimeMillis() + ".json");
        picking = true;
        try { startActivityForResult(call, intent, "saved"); }
        catch (Exception error) { picking = false; call.reject("无法打开文件保存器",error); }
    }
    @ActivityCallback
    private void saved(PluginCall call, ActivityResult result) {
        picking = false;
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) { cancelled(call); return; }
        try (OutputStream stream = getContext().getContentResolver().openOutputStream(uri,"wt")) {
            if (stream == null) throw new IllegalStateException("No output stream");
            stream.write(call.getString("content", "").getBytes(StandardCharsets.UTF_8));
            stream.flush();
            JSObject response = new JSObject(); response.put("cancelled",false); call.resolve(response);
        } catch (Exception error) { call.reject("备份文件保存失败",error); }
    }
    @PluginMethod
    public void open(PluginCall call) {
        if (picking) { call.reject("请先完成当前文件操作"); return; }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        picking = true;
        try { startActivityForResult(call, intent, "opened"); }
        catch (Exception error) { picking = false; call.reject("无法打开文件选择器",error); }
    }
    @ActivityCallback
    private void opened(PluginCall call, ActivityResult result) {
        picking = false;
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) { cancelled(call); return; }
        try (InputStream stream = getContext().getContentResolver().openInputStream(uri);
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            if (stream == null) throw new IllegalStateException("No input stream");
            byte[] buffer = new byte[8192]; int length;
            while ((length = stream.read(buffer)) != -1) {
                if (bytes.size() + length > LIMIT) throw new IllegalArgumentException("备份文件超过 2 MB");
                bytes.write(buffer,0,length);
            }
            JSObject response = new JSObject(); response.put("cancelled",false);
            response.put("content",bytes.toString(StandardCharsets.UTF_8.name())); call.resolve(response);
        } catch (Exception error) { call.reject("备份读取失败，请选择 2 MB 以内的 JSON 文件",error); }
    }
    private void cancelled(PluginCall call) {
        JSObject response = new JSObject(); response.put("cancelled",true); call.resolve(response);
    }
}
