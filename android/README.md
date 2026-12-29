# 2M Staff: the Android app for the door

One app for cashiers and controllers. It opens https://2mmedia.co/staff/ full screen; the phone number
and PIN decide the role. Changes on the site reach the phones by themselves, so a new APK is needed
only when something in this folder changes.

What the app adds to the page: the camera permission, a screen that stays on, a "no connection" screen,
links to WhatsApp and to tickets that open outside the app, and "back" that hides the app without losing a sale.

Since 1.1 it also prints tickets: the page makes the printer commands (`src/components/print/`), `Printer.java` sends them
over Bluetooth to a printer already added in the phone's settings and remembers it.

Build: see `build.sh`. The signing key is kept by the owner and must never be committed: this repository is public.

Careful: a page in WebView that touches `BarcodeDetector` crashes an app without the
`com.google.android.gms.version` line in its manifest. Keep that line. The scanner page also
turns the built-in detector off when it runs in this app.
