package ru.newvisual.nest;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * A tiny loopback HTTP server that hands the WebView the files another app shared into Nest.
 *
 * <p>A Capacitor WebView cannot fetch {@code file://} or {@code content://} URIs, and copying a
 * 50 MB video through the JavaScript bridge as base64 would allocate twice that on the heap.
 * Serving the already-copied bytes over a loopback socket is the one approach that keeps the
 * normal {@code fetch()} + {@code Blob} upload path working unchanged.
 *
 * <p>The server listens on 127.0.0.1 with an ephemeral port and answers only URLs carrying a
 * random per-process token, so nothing else on the device can read a shared file through it.
 * It dies with the process; there is nothing to clean up across launches.
 */
final class SharedFiles {
    private static final SharedFiles INSTANCE = new SharedFiles();

    static SharedFiles get() { return INSTANCE; }

    private final Map<String, File> files = new HashMap<>();
    private final String token = UUID.randomUUID().toString().replace("-", "");
    private ServerSocket socket;
    private int port;
    private Thread thread;

    private SharedFiles() { }

    /** Starts the server once and returns the port, or 0 when it could not bind. */
    synchronized int ensureStarted() {
        if (port != 0) return port;
        try {
            /* Loopback only: binding to all interfaces would expose the files on the Wi-Fi. */
            InetAddress local = InetAddress.getByName("127.0.0.1");
            socket = new ServerSocket(0, 8, local);
            port = socket.getLocalPort();
            thread = new Thread(this::serve, "nest-share-server");
            thread.setDaemon(true);
            thread.start();
        } catch (IOException err) {
            port = 0;
        }
        return port;
    }

    /** Registers a copied file and returns the absolute URL the page can fetch. */
    String publish(File file, String mime, String name) {
        int bound = ensureStarted();
        if (bound == 0) return null;
        String id = UUID.randomUUID().toString().replace("-", "");
        synchronized (files) { files.put(id, file); }
        String query = "?mime=" + urlEncode(mime) + "&name=" + urlEncode(name);
        return "http://127.0.0.1:" + bound + "/" + token + "/" + id + query;
    }

    private void serve() {
        while (!socket.isClosed()) {
            try (Socket client = socket.accept()) {
                handle(client);
            } catch (IOException err) {
                if (socket.isClosed()) return;
            }
        }
    }

    private void handle(Socket client) throws IOException {
        InputStream in = client.getInputStream();
        OutputStream out = client.getOutputStream();
        String request = readHead(in);
        if (request == null) { reply(out, 400, "text/plain", new byte[0], null); return; }
        String[] parts = request.split("\\s+");
        String method = parts[0];
        String target = parts.length > 1 ? parts[1] : "/";
        String path = target.split("\\?")[0];
        Map<String, String> query = parseQuery(target);

        /* The page runs on https and this server on http, so the browser sends a preflight
           before the fetch. Answering it here is what makes the loopback URL reachable at all.
           The token in the path, not the origin, is the access check. */
        if ("OPTIONS".equalsIgnoreCase(method)) {
            reply(out, 204, "text/plain", new byte[0], null);
            return;
        }
        if (!"GET".equalsIgnoreCase(method)) {
            reply(out, 405, "text/plain", new byte[0], null);
            return;
        }

        String id = path.substring(path.lastIndexOf('/') + 1);
        String prefix = "/" + token + "/";
        if (!path.startsWith(prefix)) {
            reply(out, 403, "text/plain", "Forbidden".getBytes(StandardCharsets.UTF_8), null);
            return;
        }

        File file;
        synchronized (files) { file = files.get(id); }
        if (file == null || !file.isFile()) {
            reply(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        String mime = query.containsKey("mime") ? query.get("mime") : "application/octet-stream";
        String name = query.containsKey("name") ? query.get("name") : file.getName();
        reply(out, 200, mime, readAll(file), name);
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            head.write(b);
            /* The request line ends at the first blank line; anything after it is a body we
               ignore, because this server only ever answers GET. Two consecutive newlines is
               the terminator, tolerating both CRLF and bare LF. */
            if (b == '\r' || b == '\n') {
                if (b == '\n') state += 1;
                if (state >= 2) break;
            } else {
                state = 0;
            }
            if (head.size() > 8192) break;
        }
        String text = head.toString("UTF-8").trim();
        return text.isEmpty() ? null : text;
    }

    private void reply(OutputStream out, int code, String mime, byte[] body, String name) throws IOException {
        String reason = code == 200 ? "OK" : code == 403 ? "Forbidden" : code == 404 ? "Not found" : "Method not allowed";
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        head.append("Content-Type: ").append(mime).append("\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
        head.append("Access-Control-Allow-Headers: *\r\n");
        head.append("Cache-Control: no-store\r\n");
        if (name != null) head.append("Content-Disposition: inline; filename=\"").append(name.replace("\"", "")).append("\"\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private static byte[] readAll(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream((int) Math.min(file.length(), 1 << 24));
            byte[] chunk = new byte[8192];
            int read;
            while ((read = in.read(chunk)) != -1) buf.write(chunk, 0, read);
            return buf.toByteArray();
        }
    }

    private static Map<String, String> parseQuery(String target) {
        Map<String, String> out = new HashMap<>();
        int q = target.indexOf('?');
        if (q < 0) return out;
        for (String pair : target.substring(q + 1).split("&")) {
            int eq = pair.indexOf('=');
            if (eq < 0) continue;
            out.put(pair.substring(0, eq), decode(pair.substring(eq + 1)));
        }
        return out;
    }

    private static String decode(String value) {
        try {
            return java.net.URLDecoder.decode(value, "UTF-8");
        } catch (Exception err) {
            return value;
        }
    }

    private static String urlEncode(String value) {
        try {
            return java.net.URLEncoder.encode(value == null ? "" : value, "UTF-8");
        } catch (Exception err) {
            return "";
        }
    }
}
