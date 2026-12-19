package com.basis.bbj.intellij.debug;

import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.Properties;

/**
 * Where the BBj DAP server listens and how a launch proves it may use it.
 * <p>
 * BBjServices starts its DAP server only when {@code com.basis.debugServer.addr} is set in
 * {@code <BBj home>/cfg/BBj.properties} and enabled (for example {@code 127.0.0.1:4711:true}, the same
 * form as the language server's address; {@code host:port} without the flag also means enabled). At each start it
 * writes a fresh secret to {@code <BBj home>/cfg/dap-server.secret}, readable only by the
 * BBjServices account; a {@code launch} without that secret is refused. Everything here is plain
 * Java with no IntelliJ dependency, so it is unit-tested directly.
 */
public final class BbjDapEndpoint {

    /** The BBj.properties key that switches the DAP server on and names its address. */
    public static final String ADDRESS_PROPERTY = "com.basis.debugServer.addr";
    /** The secret file BBjServices writes at each start, in {@code <BBj home>/cfg}. */
    public static final String SECRET_FILE = "dap-server.secret";

    /** Where BBjServices listens, whatever loopback host the property names (BBjDapWrapper.startFromProperty). */
    public static final String DEFAULT_HOST = "127.0.0.1";
    public static final int DEFAULT_PORT = 4711;

    private static final String EXPECTED = "expected host:port:enabled such as " + DEFAULT_HOST + ":" + DEFAULT_PORT + ":true";

    private final int m_port;

    BbjDapEndpoint(int port) {
        m_port = port;
    }

    /** Always {@link #DEFAULT_HOST}: BBjServices listens there for every loopback host it accepts. */
    public @NotNull String host() {
        return DEFAULT_HOST;
    }

    public int port() {
        return m_port;
    }

    /**
     * Reads the DAP address from {@code <bbjHome>/cfg/BBj.properties}. Returns {@code null} when the
     * file has no {@link #ADDRESS_PROPERTY}, which means BBjServices starts no DAP server.
     *
     * @throws IOException when BBj.properties cannot be read
     * @throws IllegalArgumentException when BBjServices would start no DAP server with the value ({@link #parse})
     */
    public static @Nullable BbjDapEndpoint fromBbjHome(@NotNull Path bbjHome) throws IOException {
        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(bbjHome.resolve("cfg").resolve("BBj.properties"))) {
            props.load(in);
        }
        String value = props.getProperty(ADDRESS_PROPERTY);
        return value == null || value.isBlank() ? null : parse(value.trim());
    }

    /**
     * Parses the property as BBjServices does ({@code DebugServerConfig.parse}): an enabled flag
     * taken from the right ({@code host:port:enabled}; {@code false} means the server is off, no
     * flag means on), then {@code host:port} split at the last colon, a non-empty host that is a loopback address, and then
     * the server listens on {@code 127.0.0.1:<port>} whatever the host. A value the server rejects
     * starts no server, so it is rejected here with that reason rather than connected to.
     * <p>
     * The server resolves the host with {@code InetAddress.getByName}; this runs on the way to a
     * launch, possibly on the EDT, so it does no DNS lookup and accepts only the literal loopback
     * forms: {@code 127.x.x.x}, {@code localhost}, and IPv6 loopback ({@code ::1}, also in brackets).
     */
    static @NotNull BbjDapEndpoint parse(@NotNull String value) {
        String address = value;
        int last = address.lastIndexOf(':');
        if (last > 0) {
            String flag = address.substring(last + 1).trim();
            if (flag.equalsIgnoreCase("false")) {
                throw invalid(value, "the DAP server is switched off. Set the last field to true (for example "
                    + DEFAULT_HOST + ":" + DEFAULT_PORT + ":true) and restart BBjServices.");
            }
            if (flag.equalsIgnoreCase("true")) {
                address = address.substring(0, last);
            }
        }
        int colon = address.lastIndexOf(':');
        if (colon <= 0) {
            throw invalid(value, "BBjServices starts no DAP server with that value; " + EXPECTED);
        }
        String host = address.substring(0, colon).trim();
        int port;
        try {
            port = Integer.parseInt(address.substring(colon + 1).trim());
        } catch (NumberFormatException e) {
            throw invalid(value, "BBjServices starts no DAP server with that value; " + EXPECTED);
        }
        if (port < 1 || port > 65535) {
            throw invalid(value, "the port must be 1 to 65535; " + EXPECTED);
        }
        if (!isLiteralLoopback(host)) {
            throw invalid(value, "BBjServices starts no DAP server with that value: the host must be a "
                + "loopback address (127.0.0.1, ::1 or localhost); " + EXPECTED);
        }
        return new BbjDapEndpoint(port);
    }

    private static IllegalArgumentException invalid(String value, String reason) {
        return new IllegalArgumentException(ADDRESS_PROPERTY + " is \"" + value + "\": " + reason);
    }

    /** Loopback without a name lookup: 127.x.x.x, localhost, or an IPv6 literal that is loopback. */
    static boolean isLiteralLoopback(@NotNull String host) {
        if (host.equalsIgnoreCase("localhost")) {
            return true;
        }
        if (host.matches("127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}")) {
            for (String octet : host.split("\\.")) {
                if (Integer.parseInt(octet) > 255) {
                    return false;
                }
            }
            return true;
        }
        String v6 = host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
        if (!v6.contains(":")) {
            return false;
        }
        try {
            // In brackets InetAddress parses an IPv6 literal and never looks the name up.
            return InetAddress.getByName("[" + v6 + "]").isLoopbackAddress();
        } catch (UnknownHostException e) {
            return false;
        }
    }

    /**
     * Reads the secret of the running BBjServices. The caller turns the exceptions into a message
     * for the user; the secret itself is never logged or shown.
     *
     * @throws NoSuchFileException when BBjServices has not written it (DAP server off, or another BBj home)
     * @throws IOException when it cannot be read (typically: BBjServices runs as another user)
     */
    public static @NotNull String readSecret(@NotNull Path bbjHome) throws IOException {
        String secret = Files.readString(secretFile(bbjHome), StandardCharsets.UTF_8).trim();
        if (secret.isEmpty()) {
            throw new IOException(secretFile(bbjHome) + " is empty");
        }
        return secret;
    }

    /**
     * The message when {@code <BBj home>/.lib/bbjds} is missing, else null. Without that folder
     * BBjServices starts no DAP server (BBjDapWrapper.start logs "BBj DAP server not installed");
     * deployJars deletes it. Checked only when the server is not reachable, so a working setup is
     * never second-guessed. Same text as VS Code ({@code requireDapServerInstalled}).
     */
    public static @Nullable String notInstalledMessage(@NotNull Path bbjHome) {
        Path dir = bbjHome.resolve(".lib").resolve("bbjds");
        if (Files.isDirectory(dir)) {
            return null;
        }
        return "The BBj DAP server is not installed: " + dir + " is missing."
            + " Install BBj 27.00 or later with the installer feature BBj Language/Debug Servers (Development Environment) and restart BBjServices.";
    }

    public static @NotNull Path secretFile(@NotNull Path bbjHome) {
        return bbjHome.resolve("cfg").resolve(SECRET_FILE);
    }

    /**
     * One connect attempt, closed at once. LSP4IJ itself retries without a pause and without a
     * message while nothing listens, so the descriptor checks first and reports a clear error.
     */
    public boolean isReachable(int timeoutMillis) {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(DEFAULT_HOST, m_port), timeoutMillis);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    @Override
    public String toString() {
        return DEFAULT_HOST + ":" + m_port;
    }
}
