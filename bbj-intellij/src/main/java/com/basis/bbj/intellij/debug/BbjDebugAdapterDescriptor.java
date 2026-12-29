package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjFileType;
import com.basis.bbj.intellij.BbjSettings;
import com.basis.bbj.intellij.actions.RunWorkingDirectory;
import com.basis.bbj.intellij.config.BbjConfigPathService;
import com.basis.bbj.intellij.config.ConfigPaths;
import com.intellij.execution.ExecutionException;
import com.intellij.execution.RunCanceledByUserException;
import com.intellij.execution.configurations.RunConfigurationOptions;
import com.intellij.execution.process.NopProcessHandler;
import com.intellij.execution.process.ProcessHandler;
import com.intellij.execution.runners.ExecutionEnvironment;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.fileTypes.FileType;
import com.intellij.openapi.progress.ProcessCanceledException;
import com.intellij.openapi.progress.ProgressManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.util.ThrowableComputable;
import com.intellij.openapi.util.text.StringUtil;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.util.execution.ParametersListUtil;
import com.redhat.devtools.lsp4ij.dap.DAPDebugProcess;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.dap.client.DAPClient;
import com.redhat.devtools.lsp4ij.dap.definitions.DebugAdapterServerDefinition;
import com.redhat.devtools.lsp4ij.dap.descriptors.DAPProcessTerminatedListener;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterDescriptor;
import com.redhat.devtools.lsp4ij.dap.descriptors.ServerReadyConfig;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.nio.file.AccessDeniedException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.Map;

/**
 * One BBj debug session. The BBj DAP server already runs inside BBjServices, so nothing is
 * started: {@link #startServer()} checks that the server is there and returns a process handler
 * without a process, and LSP4IJ connects to the server's socket ({@link #getServerReadyConfig})
 * and sends {@code launch} with {@link #getDapParameters()}. This is LSP4IJ's own attach pattern
 * (NopProcessHandler + address and port), used for a launch.
 */
public class BbjDebugAdapterDescriptor extends DebugAdapterDescriptor {

    private static final int CONNECT_CHECK_MILLIS = 2000;

    /** The oldest LSP4IJ this package works with (build.gradle.kts, minLsp4ijVersion). */
    static final String MIN_LSP4IJ_VERSION = "0.30.1";

    static final String GENERIC_CONFIGURATION_MESSAGE = "BBj programs are debugged with a BBj Debug run "
        + "configuration (Run > Edit Configurations > + > BBj Debug), not with a generic Debug Adapter "
        + "Protocol configuration.";

    private BbjDapEndpoint m_endpoint;
    private BbjDebugLaunch m_launch;
    private Map<String, Object> m_parameters;

    public BbjDebugAdapterDescriptor(@NotNull RunConfigurationOptions options, @NotNull ExecutionEnvironment environment,
                                     @Nullable DebugAdapterServerDefinition serverDefinition) {
        super(options, environment, serverDefinition);
        // BBj's hover text (cust!, qty[i], line.item$) instead of LSP4IJ's Java identifiers.
        setVariableSupport(new BbjDebugAdapterVariableSupport());
    }

    /** Set when {@link #prepare()} failed inside {@link #getServerReadyConfig}, which cannot throw it. */
    private ExecutionException m_prepareError;

    /**
     * Fails with the message from {@link #prepare()} if a launch is not possible. LSP4IJ
     * ({@code DAPCommandLineState.startProcess}, 0.30.1 and 0.31.2) calls {@link #getServerReadyConfig}
     * first and this method second, so the checks usually ran already.
     */
    @Override
    public ProcessHandler startServer() throws ExecutionException {
        prepare();
        ProcessHandler handler = new NopProcessHandler();
        DAPProcessTerminatedListener.attach(handler);
        return handler;
    }

    /**
     * Checks everything a launch needs, once, and fails with a message the user can act on: BBj
     * home, the DAP server switched on, reachable, and its secret readable. LSP4IJ itself would
     * retry an unreachable port without a pause and without a message.
     */
    private void prepare() throws ExecutionException {
        if (m_prepareError != null) {
            throw m_prepareError;
        }
        if (m_parameters != null) {
            return;
        }
        // LSP4IJ's generic "Debug Adapter Protocol" configuration lists every registered server,
        // ours ("bbj") too; its options are not ours, and the casts below would throw.
        if (!(options instanceof BbjDebugRunConfigurationOptions)) {
            throw new ExecutionException(GENERIC_CONFIGURATION_MESSAGE);
        }
        checkLsp4ijVersion();
        confirmRemoteAppUrl((BbjDebugRunConfigurationOptions) options);
        // On the EDT (checked with javap, 2026-11-30): ExecutionManagerImpl.doStartRunProfile
        // (IntelliJ 2025.3.6.3) posts the start with Application.invokeLater; it calls
        // AsyncProgramRunner.execute -> DAPDebugRunner.execute -> doExecute ->
        // XDebuggerManager.startSession -> XDebugProcessStarter.start -> DAPCommandLineState
        // .startProcess -> getServerReadyConfig -> here (LSP4IJ 0.30.1, 0.31.2), all synchronous. The
        // checks read files and wait up to CONNECT_CHECK_MILLIS for a socket, so they run under a
        // modal, cancellable progress there.
        if (ApplicationManager.getApplication().isDispatchThread()) {
            try {
                ProgressManager.getInstance().runProcessWithProgressSynchronously(
                    (ThrowableComputable<Void, ExecutionException>) () -> {
                        connect();
                        return null;
                    }, "Connecting to the BBj DAP server", true, environment.getProject());
            } catch (ProcessCanceledException e) {
                // IntelliJ shows no error for this one: the user cancelled, the launch just ends.
                throw new RunCanceledByUserException();
            }
        } else {
            connect();
        }
    }

    /**
     * For DWC/BUI with an app URL on another host, asks once before anything is started: the
     * browser will send the one-time debug token there. Asked here, on the EDT before the
     * progress of {@link #prepare()}, so that no token exists, let alone leaves, before the user
     * agrees. Cancel ends the launch quietly.
     */
    private void confirmRemoteAppUrl(@NotNull BbjDebugRunConfigurationOptions o) throws ExecutionException {
        String url = o.getAppUrl();
        if (!o.getClient().isWeb() || url == null || url.isBlank()) {
            return;
        }
        String host = BbjDebugLaunch.remoteHost(url);
        if (host == null) {
            return;
        }
        boolean[] open = {false};
        // Cancel is the default button: Enter must not send the token to another host
        // (showYesNoDialog made "Open" the default; seen in runIde 2025.3.6.3 on 2026-11-30).
        Runnable ask = () -> open[0] = Messages.showDialog(environment.getProject(),
            "The one-time debug token of this session will be sent to " + host
                + ", which is not this machine. Open " + url + " with it?",
            "BBj Debug", new String[] {"Open", "Cancel"}, 1, Messages.getWarningIcon()) == 0;
        if (ApplicationManager.getApplication().isDispatchThread()) {
            ask.run();
        } else {
            ApplicationManager.getApplication().invokeAndWait(ask, ModalityState.defaultModalityState());
        }
        if (!open[0]) {
            throw new RunCanceledByUserException();
        }
    }

    /** The checks of {@link #prepare()} that touch files and the network. */
    private void connect() throws ExecutionException {
        Path home = bbjHome();
        try {
            m_endpoint = BbjDapEndpoint.fromBbjHome(home);
        } catch (IOException e) {
            throw new ExecutionException("Cannot read " + home.resolve("cfg/BBj.properties") + ": " + e.getMessage(), e);
        } catch (IllegalArgumentException e) {
            throw new ExecutionException(e.getMessage(), e);
        }
        if (m_endpoint == null) {
            throw new ExecutionException("BBjServices has no DAP server switched on. Set "
                + BbjDapEndpoint.ADDRESS_PROPERTY + "=127.0.0.1:4711:true in " + home.resolve("cfg/BBj.properties")
                + " and restart BBjServices. Debugging needs BBj 27.00 or later with the installer feature BBj Language/Debug Servers.");
        }
        if (!m_endpoint.isReachable(CONNECT_CHECK_MILLIS)) {
            String notInstalled = BbjDapEndpoint.notInstalledMessage(home);
            if (notInstalled != null) {
                throw new ExecutionException(notInstalled);
            }
            throw new ExecutionException("The BBj DAP server is not reachable at " + m_endpoint
                + ". Is BBjServices running (with " + BbjDapEndpoint.ADDRESS_PROPERTY + " set)?");
        }
        ProgressManager.checkCanceled();
        String secret = readSecret(home);
        m_launch = createLaunch();
        m_parameters = m_launch.toDapParameters(secret);
    }

    @Override
    public @NotNull Map<String, Object> getDapParameters() {
        if (m_parameters == null) {
            throw new IllegalStateException("BBj debug launch arguments requested before startServer()");
        }
        return m_parameters;
    }

    @Override
    public @NotNull ServerReadyConfig getServerReadyConfig(@NotNull DebugMode debugMode) {
        try {
            prepare();
        } catch (ExecutionException e) {
            // Reported by startServer(), which LSP4IJ calls next and which may throw it.
            m_prepareError = e;
            return new ServerReadyConfig("127.0.0.1", 0);
        }
        return new ServerReadyConfig(m_endpoint.host(), m_endpoint.port());
    }

    @Override
    public @NotNull DebugMode getDebugMode() {
        return DebugMode.LAUNCH;
    }

    @Override
    public @Nullable FileType getFileType() {
        return BbjFileType.INSTANCE;
    }

    @Override
    public boolean isDebuggableFile(@NotNull VirtualFile file, @NotNull Project project) {
        return file.getFileType() == BbjFileType.INSTANCE;
    }

    /**
     * The top-level session gets {@link BbjDapClient}: it reports a session that did not start
     * without Java class names, and for DWC or BUI opens the browser once the server waits for it.
     * Child sessions ({@code parentClient != null}), and a generic DAP configuration that names
     * our server (which {@link #prepare()} refuses), get LSP4IJ's own client.
     * <p>
     * Both get the trace level capped by {@link #capTrace}.
     */
    @Override
    public @NotNull DAPClient createClient(@NotNull DAPDebugProcess debugProcess,
                                           @NotNull Map<String, Object> dapParameters, boolean isDebug,
                                           @NotNull DebugMode debugMode, @NotNull ServerTrace serverTrace,
                                           @Nullable DAPClient parentClient) {
        ServerTrace trace = capTrace(serverTrace);
        if (parentClient == null && options instanceof BbjDebugRunConfigurationOptions) {
            String browserUrl = null;
            if (m_launch != null && m_launch.client().isWeb()) {
                String appUrl = ((BbjDebugRunConfigurationOptions) options).getAppUrl();
                browserUrl = BbjDebugLaunch.browserUrl(appUrl, m_launch.debugToken());
            }
            return new BbjDapClient(debugProcess, dapParameters, isDebug, debugMode, trace, browserUrl);
        }
        return super.createClient(debugProcess, dapParameters, isDebug, debugMode, trace, parentClient);
    }

    /**
     * {@code verbose} becomes {@code messages}. At {@code verbose} LSP4IJ's TracingMessageConsumer
     * (0.30.1, 0.31.2) prints every message with "Params: ..." in the Debug console, which would show the
     * {@code launch} request's {@code secret} and {@code debugToken}; at {@code messages} it prints
     * only the method names.
     */
    static @NotNull ServerTrace capTrace(@NotNull ServerTrace trace) {
        return trace == ServerTrace.verbose ? ServerTrace.messages : trace;
    }

    /** The launch of this session; for DWC/BUI it carries the token the browser URL needs. */
    public @Nullable BbjDebugLaunch getLaunch() {
        return m_launch;
    }

    /**
     * plugin.xml cannot ask for a minimum version of a plugin it depends on, so an older LSP4IJ
     * would load and then fail in the middle of a session on a missing method. A clear message
     * instead, before anything is started.
     * <p>
     * The version is read from the {@code META-INF/plugin.xml} in the jar that holds LSP4IJ's
     * {@code DAPDebugProcess}: both platform ways to look a plugin up, {@code
     * PluginManagerCore.getPlugin(PluginId)} and {@code PluginManager.getPluginByClass}, are internal
     * API from IntelliJ 2026.2 on (plugin verifier, 2026-11-30). If the file cannot be read, the
     * check is skipped rather than blocking a launch.
     */
    private static void checkLsp4ijVersion() throws ExecutionException {
        String installed = lsp4ijVersion();
        if (installed != null && !isSupportedLsp4ijVersion(installed)) {
            throw new ExecutionException("The BBj debugger needs LSP4IJ " + MIN_LSP4IJ_VERSION
                + " or later; installed: " + installed + ". Update LSP4IJ in Settings > Plugins.");
        }
    }

    /** The installed LSP4IJ's version from its own plugin.xml, or null when it cannot be read. */
    static @Nullable String lsp4ijVersion() {
        java.net.URL cls = DAPDebugProcess.class.getResource("DAPDebugProcess.class");
        if (cls == null || !"jar".equals(cls.getProtocol())) {
            return null;
        }
        String s = cls.toString();
        try (java.io.InputStream in = new java.net.URI(s.substring(0, s.indexOf("!/") + 2) + "META-INF/plugin.xml")
                .toURL().openStream()) {
            return versionFromPluginXml(new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    /** The {@code <version>} of a plugin.xml, or null. */
    static @Nullable String versionFromPluginXml(@NotNull String xml) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("<version>\\s*([^<\\s]+)\\s*</version>").matcher(xml);
        return m.find() ? m.group(1) : null;
    }

    /** Whether {@code version} is {@link #MIN_LSP4IJ_VERSION} or later, compared number by number. */
    static boolean isSupportedLsp4ijVersion(@NotNull String version) {
        return StringUtil.compareVersionNumbers(version, MIN_LSP4IJ_VERSION) >= 0;
    }

    private static @NotNull Path bbjHome() throws ExecutionException {
        String home = BbjSettings.getInstance().getState().bbjHomePath;
        if (home == null || home.isBlank()) {
            throw new ExecutionException("BBj home is not set (Settings > Languages & Frameworks > BBj).");
        }
        Path p = toPath(home, "BBj home");
        if (!Files.isDirectory(p)) {
            throw new ExecutionException("BBj home does not exist: " + home);
        }
        return p;
    }

    private static @NotNull String readSecret(@NotNull Path home) throws ExecutionException {
        Path file = BbjDapEndpoint.secretFile(home);
        try {
            return BbjDapEndpoint.readSecret(home);
        } catch (NoSuchFileException e) {
            throw new ExecutionException(file + " does not exist. BBjServices writes it when it starts its DAP "
                + "server; is this the BBj home of the running BBjServices?", e);
        } catch (AccessDeniedException e) {
            throw new ExecutionException("Cannot read " + file + ": BBjServices runs as another user. "
                + "Only that user may debug through it.", e);
        } catch (IOException e) {
            throw new ExecutionException("Cannot read " + file + ": " + e.getMessage(), e);
        }
    }

    private @NotNull BbjDebugLaunch createLaunch() throws ExecutionException {
        BbjDebugRunConfigurationOptions o = (BbjDebugRunConfigurationOptions) options;
        String program = o.getProgram();
        String cwd = o.getWorkingDirectory();
        if (cwd == null || cwd.isBlank()) {
            Path parent = toPath(program, "Program").getParent();
            cwd = RunWorkingDirectory.forFile(environment.getProject().getBasePath(), program,
                parent == null ? null : parent.toString());
        }
        String config = o.getConfigPath();
        if (config == null || config.isBlank()) {
            String active = ConfigPaths.normalizeSetting(BbjConfigPathService.getInstance().activeConfigPath());
            config = !active.isEmpty() && Files.isRegularFile(toPath(active, "The config path in the BBj settings"))
                ? active : null;
        }
        // As Run As BBj Program (BbjRunActionBase.getClasspathArg): the classpath from the BBj settings.
        String classpath = com.basis.bbj.intellij.BbjSettings.getInstance().getState().classpathEntry;
        return new BbjDebugLaunch(program, ParametersListUtil.parse(o.getProgramArgs()), cwd, config,
            classpath, o.isStopOnEntry(), o.getConsole(), o.getClient());
    }

    /** {@link Path#of} on text the user typed; a malformed path fails the launch naming the field. */
    static @NotNull Path toPath(@NotNull String text, @NotNull String field) throws ExecutionException {
        try {
            return Path.of(text);
        } catch (InvalidPathException e) {
            throw new ExecutionException(field + " is not a valid path: " + text + " (" + e.getReason() + ")", e);
        }
    }
}
