package co.twommedia.staff;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

/**
 * The door staff page (https://2mmedia.co/staff/) as an app. The page itself is always the live one,
 * so changes on the site reach every phone without a new APK. What the app adds: the camera permission,
 * a screen that stays on, a clear "no connection" screen, WhatsApp links that open WhatsApp, and printing (Printer).
 */
public class MainActivity extends Activity {
    private static final String HOST = "2mmedia.co";
    private static final String START = "https://" + HOST + "/staff/";
    private static final int CAMERA = 1;
    private static final long STALE = 3 * 60 * 60 * 1000; // after this long in the background, take the page afresh

    private WebView web;
    private Printer printer;
    private View offline;
    private boolean failed;
    private PermissionRequest waiting; // the page asked for the camera, the person has not answered yet
    private boolean refused; // the camera was refused and nobody has touched the screen since
    private long leftAt;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(R.layout.main);
        offline = findViewById(R.id.offline);
        findViewById(R.id.retry).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                load();
            }
        });
        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0A0A);
        ((FrameLayout) findViewById(R.id.holder)).addView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // keeps the sign-in
        s.setMediaPlaybackRequiresUserGesture(false); // the camera picture starts by itself
        s.setSupportMultipleWindows(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(Math.min(s.getTextZoom(), 115)); // a huge system font would push the buttons off the screen
        s.setUserAgentString(s.getUserAgentString() + " 2MStaffApp/1");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        printer = new Printer(this, web);
        web.addJavascriptInterface(printer, "TwoMPrinter"); // only our own page is ever opened here, see Pages
        load();
    }

    private void load() {
        failed = false;
        web.loadUrl(START);
    }

    private void showOffline() {
        failed = true;
        offline.setVisibility(View.VISIBLE);
        web.setVisibility(View.INVISIBLE);
    }

    private static boolean ours(Uri u) {
        return "https".equals(u.getScheme()) && HOST.equals(u.getHost());
    }

    private final class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri u = Uri.parse(url);
            if (ours(u) && u.getPath() != null && u.getPath().startsWith("/staff")) return false;
            String scheme = u.getScheme();
            if ("https".equals(scheme) || "http".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme) || "whatsapp".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, R.string.no_app, Toast.LENGTH_LONG).show();
                }
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (failed) return;
            offline.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            web.requestFocus();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) showOffline();
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel(); // never go on over a connection that is not ours
            if (START.equals(error.getUrl())) showOffline();
        }

        // The page's process was closed to free memory. Start over instead of crashing.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            ((FrameLayout) findViewById(R.id.holder)).removeView(web);
            web.destroy();
            web = null;
            recreate();
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean camera = false;
            for (String r : request.getResources()) camera |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r);
            if (!camera || !ours(request.getOrigin())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                allow(request);
            } else if (refused) {
                request.deny(); // the scanner makes several tries in a row: ask the person once
            } else {
                waiting = request;
                requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA);
            }
        }

        /** Nothing in place of WebView's own grey "play" picture while the camera starts. */
        @Override
        public Bitmap getDefaultVideoPoster() {
            return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (waiting == request) waiting = null;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                .setMessage(message)
                .setPositiveButton(android.R.string.ok, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        result.confirm();
                    }
                })
                .setNegativeButton(android.R.string.cancel, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        result.cancel();
                    }
                })
                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                    @Override
                    public void onCancel(DialogInterface d) {
                        result.cancel();
                    }
                })
                .show();
            return true;
        }
    }

    private static void allow(PermissionRequest request) {
        request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == Printer.PERMISSION) printer.permission(results);
        if (code != CAMERA) return;
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        PermissionRequest request = waiting;
        waiting = null;
        refused = !ok;
        if (request != null) {
            if (ok) allow(request);
            else request.deny();
        }
        // Android no longer shows its own question: only the phone's settings help now.
        if (!ok && results.length > 0 && !shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) {
            new AlertDialog.Builder(this)
                .setMessage(R.string.camera_off)
                .setPositiveButton(R.string.open_settings, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
                    }
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent intent) {
        super.onActivityResult(code, result, intent);
        if (code == Printer.TURN_ON) printer.turnedOn(result == RESULT_OK);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web == null) return;
        web.onResume();
        if (leftAt > 0 && SystemClock.elapsedRealtime() - leftAt > STALE) load();
        leftAt = 0;
    }

    /** WebView gives the camera only to a page in focus. Without this the scanner waits until someone touches the screen. */
    @Override
    public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has && web != null) web.requestFocus();
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent e) {
        refused = false;
        return super.dispatchTouchEvent(e);
    }

    @Override
    protected void onPause() {
        // Android's own camera question also pauses the app. The page must not notice, or the scanner starts twice.
        if (web != null && waiting == null) {
            web.onPause();
            leftAt = SystemClock.elapsedRealtime();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** Back puts the app away and keeps it as it is: a half-finished sale is not lost by one touch. */
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }
}
