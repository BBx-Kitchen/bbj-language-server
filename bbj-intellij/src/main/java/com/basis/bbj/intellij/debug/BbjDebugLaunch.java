package com.basis.bbj.intellij.debug;

import com.intellij.openapi.util.io.FileUtil;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The arguments of one DAP {@code launch} request to the BBj DAP server, built from a BBj Debug
 * run configuration. The server checks every field (dapserver {@code BbjDebugSession.launch}); this
 * class only gives each the JSON type the server expects and leaves empty fields out, so the
 * server's own defaults apply (config: BBj's own; console: a SysConsole window).
 * <p>
 * The working directory is normally sent for a BBj launch: an empty field in the configuration
 * means {@code RunWorkingDirectory.forFile} (BbjDebugAdapterDescriptor), the project directory
 * when the program lies inside the project, else the program's directory, as Run As BBj Program.
 */
public final class BbjDebugLaunch {

    /** How a SysConsole/GUI program shows its console. */
    public enum Console {
        /** A SysConsole window, as a plain {@code bbj} run: GUI programs and INPUT work. The default. */
        WINDOW("window"),
        /** No window; PRINT output appears in the IDE's Debug console. No GUI, no INPUT. */
        IO("io");

        final String m_dap;

        Console(String dap) {
            m_dap = dap;
        }
    }

    /** Which client runs the program. */
    public enum Client {
        /** BBjServices starts the program itself (SysConsole or desktop GUI). */
        BBJ(null),
        /** A DWC browser session started by the IDE with {@code ?bbjdebug=<token>}. */
        DWC("dwc"),
        /** A BUI browser session started by the IDE with {@code ?bbjdebug=<token>}. */
        BUI("bui");

        final String m_dap;

        Client(String dap) {
            m_dap = dap;
        }

        public boolean isWeb() {
            return m_dap != null;
        }
    }

    private final String m_program;
    private final List<String> m_args;
    private final String m_cwd;
    private final String m_config;
    private final String m_classpath;
    private final boolean m_stopOnEntry;
    private final Console m_console;
    private final Client m_client;
    private final String m_debugToken;

    /**
     * @param program   absolute path of the .bbj program (for DWC/BUI: shown as the program's name)
     * @param args      program arguments (ARGV(1), ARGV(2), ...), already split
     * @param cwd       working directory, or null/blank for the server's default (the program's directory)
     * @param config    config.bbx, or null/blank for BBj's own
     * @param client    BBJ, DWC or BUI; for DWC and BUI a fresh debug token is made
     */
    public BbjDebugLaunch(@NotNull String program, @NotNull List<String> args, @Nullable String cwd,
                          @Nullable String config, boolean stopOnEntry, @NotNull Console console,
                          @NotNull Client client) {
        this(program, args, cwd, config, null, stopOnEntry, console, client);
    }

    /**
     * @param classpath a classpath name from Enterprise Manager (bbj -CP), as Run As BBj Program
     *                  passes it; null, blank or EM Config's "--" for none
     */
    public BbjDebugLaunch(@NotNull String program, @NotNull List<String> args, @Nullable String cwd,
                          @Nullable String config, @Nullable String classpath, boolean stopOnEntry,
                          @NotNull Console console, @NotNull Client client) {
        m_program = program;
        m_args = List.copyOf(args);
        m_cwd = blankToNull(cwd);
        m_config = blankToNull(config);
        m_classpath = "--".equals(blankToNull(classpath)) ? null : blankToNull(classpath);
        m_stopOnEntry = stopOnEntry;
        m_console = console;
        m_client = client;
        m_debugToken = client.isWeb() ? UUID.randomUUID().toString() : null;
    }

    public @NotNull Client client() {
        return m_client;
    }

    /** The token that ties this launch to one browser session; null for a non-web launch. */
    public @Nullable String debugToken() {
        return m_debugToken;
    }

    /**
     * The {@code launch} arguments, the secret included. The map goes only to the DAP server;
     * it must not be logged. LSP4IJ's DAP trace prints it at level {@code verbose}, so
     * {@code BbjDebugAdapterDescriptor.capTrace} never lets a session trace above {@code messages}.
     */
    public @NotNull Map<String, Object> toDapParameters(@NotNull String secret) {
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("type", "bbj");
        p.put("request", "launch");
        p.put("name", "Debug " + fileName(m_program));
        p.put("program", m_program);
        if (m_client.isWeb()) {
            p.put("client", m_client.m_dap);
            p.put("debugToken", m_debugToken);
        } else {
            if (!m_args.isEmpty()) {
                p.put("args", m_args);
            }
            if (m_cwd != null) {
                p.put("cwd", m_cwd);
            }
            if (m_config != null) {
                p.put("config", m_config);
            }
            if (m_classpath != null) {
                p.put("classpath", m_classpath);
            }
            p.put("console", m_console.m_dap);
        }
        p.put("stopOnEntry", m_stopOnEntry);
        p.put("secret", secret);
        return p;
    }

    /**
     * The URL the browser opens for a DWC/BUI session: the app's URL from Enterprise Manager with
     * {@code bbjdebug=<token>} added as a query parameter (after {@code ?}, or {@code &} if the
     * URL has a query already). A {@code #fragment} stays at the end.
     */
    public static @NotNull String browserUrl(@NotNull String appUrl, @NotNull String debugToken) {
        String url = appUrl.trim();
        String fragment = "";
        int hash = url.indexOf('#');
        if (hash >= 0) {
            fragment = url.substring(hash);
            url = url.substring(0, hash);
        }
        return url + (url.contains("?") ? "&" : "?") + "bbjdebug=" + debugToken + fragment;
    }

    /**
     * The host of a DWC/BUI app URL if it is not this machine, else null. The browser sends the
     * debug token to that host, so a launch asks first (BbjDebugAdapterDescriptor). Local means
     * localhost, 127.x.x.x or IPv6 loopback, by their literal forms (no name lookup). A URL
     * without a readable host is not local; its text is returned instead.
     */
    public static @Nullable String remoteHost(@NotNull String appUrl) {
        String host;
        try {
            host = new URI(appUrl.trim()).getHost();
        } catch (URISyntaxException e) {
            host = null;
        }
        if (host == null || host.isEmpty()) {
            return appUrl.trim();
        }
        return BbjDapEndpoint.isLiteralLoopback(host) ? null : host;
    }

    /**
     * Whether a file's VirtualFile path ('/' on every OS) and a configuration's program path
     * (which the Browse button stores with '\' on Windows) name the same program.
     */
    public static boolean isSameProgram(@NotNull String virtualFilePath, @Nullable String programPath) {
        return programPath != null && FileUtil.pathsEqual(FileUtil.toSystemIndependentName(virtualFilePath),
            FileUtil.toSystemIndependentName(programPath));
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s;
    }

    private static String fileName(String path) {
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        return slash < 0 ? path : path.substring(slash + 1);
    }
}
