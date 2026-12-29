package co.twommedia.staff;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

/**
 * Prints for the page (src/components/print/printer.ts): it hands over ready printer commands, this class sends them
 * over Bluetooth to a printer added in the phone's settings. The chosen printer is remembered.
 * The answer to the page: ok, cancel, denied, off, none, failed or busy.
 */
final class Printer {
    static final int PERMISSION = 2;
    static final int TURN_ON = 3;
    private static final UUID SERIAL = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final int PART = 512; // small pieces with pauses, or the printer drops lines

    private final Activity activity;
    private final WebView web;
    private final SharedPreferences saved;
    private String id; // the job in work, null when free
    private byte[] data;
    private boolean choose;

    Printer(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        saved = activity.getSharedPreferences("printer", Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public void print(final String job, final String base64, final boolean another) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (id != null) {
                    answer(job, "busy");
                    return;
                }
                id = job;
                choose = another;
                try {
                    data = Base64.decode(base64, Base64.DEFAULT);
                } catch (IllegalArgumentException e) {
                    done("failed");
                    return;
                }
                start();
            }
        });
    }

    private void start() {
        if (Build.VERSION.SDK_INT >= 31 && activity.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[] {Manifest.permission.BLUETOOTH_CONNECT}, PERMISSION);
            return;
        }
        BluetoothAdapter adapter = adapter();
        if (adapter == null) {
            done("none");
            return;
        }
        if (!adapter.isEnabled()) {
            try {
                activity.startActivityForResult(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), TURN_ON);
            } catch (ActivityNotFoundException e) {
                done("off");
            }
            return;
        }
        final List<BluetoothDevice> list = new ArrayList<>(adapter.getBondedDevices());
        String last = saved.getString("address", "");
        if (!choose) {
            for (BluetoothDevice d : list) {
                if (d.getAddress().equals(last)) {
                    send(d);
                    return;
                }
            }
        }
        if (list.isEmpty()) noPrinter();
        else pick(list);
    }

    void permission(int[] results) {
        if (id == null) return;
        if (results.length == 0) done("cancel"); // another question of the phone was still open
        else if (results[0] == PackageManager.PERMISSION_GRANTED) start();
        else done("denied");
    }

    void turnedOn(boolean on) {
        if (id == null) return;
        if (on) start();
        else done("off");
    }

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) activity.getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    /** Printers first; the rest stays in the list, as cheap printers often call themselves something else. */
    private void pick(final List<BluetoothDevice> list) {
        Collections.sort(list, new Comparator<BluetoothDevice>() {
            @Override
            public int compare(BluetoothDevice a, BluetoothDevice b) {
                return Boolean.compare(isPrinter(b), isPrinter(a));
            }
        });
        CharSequence[] names = new CharSequence[list.size()];
        for (int i = 0; i < names.length; i++) {
            String name = list.get(i).getName();
            names[i] = name == null || name.isEmpty() ? list.get(i).getAddress() : name;
        }
        new AlertDialog.Builder(activity)
            .setTitle(R.string.pick_printer)
            .setItems(names, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int which) {
                    send(list.get(which));
                }
            })
            .setNeutralButton(R.string.bluetooth_settings, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int which) {
                    done("cancel");
                    openSettings();
                }
            })
            .setNegativeButton(android.R.string.cancel, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int which) {
                    done("cancel");
                }
            })
            .setOnCancelListener(new DialogInterface.OnCancelListener() {
                @Override
                public void onCancel(DialogInterface d) {
                    done("cancel");
                }
            })
            .show();
    }

    private static boolean isPrinter(BluetoothDevice d) {
        BluetoothClass c = d.getBluetoothClass();
        return c != null && c.getMajorDeviceClass() == BluetoothClass.Device.Major.IMAGING;
    }

    private void noPrinter() {
        done("none");
        new AlertDialog.Builder(activity)
            .setMessage(R.string.no_printer)
            .setPositiveButton(R.string.bluetooth_settings, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int which) {
                    openSettings();
                }
            })
            .setNegativeButton(android.R.string.cancel, null)
            .show();
    }

    private void openSettings() {
        try {
            activity.startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
        } catch (ActivityNotFoundException e) {
            // no such screen on this phone
        }
    }

    private void send(final BluetoothDevice device) {
        final byte[] bytes = data;
        new Thread(new Runnable() {
            @Override
            public void run() {
                final boolean ok = transfer(device, bytes);
                activity.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (ok) saved.edit().putString("address", device.getAddress()).apply();
                        done(ok ? "ok" : "failed");
                    }
                });
            }
        }, "printer").start();
    }

    private static boolean transfer(BluetoothDevice device, byte[] bytes) {
        BluetoothSocket socket = null;
        try {
            socket = connect(device);
            OutputStream out = socket.getOutputStream();
            for (int at = 0; at < bytes.length; at += PART) {
                out.write(bytes, at, Math.min(PART, bytes.length - at));
                out.flush();
                Thread.sleep(20);
            }
            Thread.sleep(1500); // closing at once cuts off what the printer has not taken yet
            return true;
        } catch (IOException | InterruptedException | SecurityException e) {
            return false;
        } finally {
            close(socket);
        }
    }

    private static BluetoothSocket connect(BluetoothDevice device) throws IOException {
        BluetoothSocket socket = device.createRfcommSocketToServiceRecord(SERIAL);
        try {
            socket.connect();
            return socket;
        } catch (IOException e) {
            close(socket);
        }
        // Some printers take only a connection without encryption.
        socket = device.createInsecureRfcommSocketToServiceRecord(SERIAL);
        try {
            socket.connect();
            return socket;
        } catch (IOException e) {
            close(socket);
            throw e;
        }
    }

    private static void close(BluetoothSocket socket) {
        if (socket == null) return;
        try {
            socket.close();
        } catch (IOException e) {
            // already closed
        }
    }

    private void done(String result) {
        String job = id;
        id = null;
        data = null;
        if (job != null) answer(job, result);
    }

    private void answer(String job, String result) {
        if (!job.matches("\\d+")) return; // only a number made by our page goes back into it
        web.evaluateJavascript("window.__2mPrinted&&window.__2mPrinted('" + job + "','" + result + "')", null);
    }
}
