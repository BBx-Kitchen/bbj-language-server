package com.basis.bbj.intellij.debug;

import com.intellij.execution.ui.ConsoleViewContentType;
import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.xdebugger.XDebugSession;
import com.redhat.devtools.lsp4ij.dap.DAPDebugProcess;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.dap.client.DAPClient;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.eclipse.lsp4j.jsonrpc.ResponseErrorException;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;

/**
 * The DAP client of a top-level BBj debug session (child sessions from {@code startDebugging} get
 * LSP4IJ's own client, {@link BbjDebugAdapterDescriptor#createClient}).
 * <p>
 * <b>DWC and BUI:</b> the browser starts the program, not the DAP server: once the server waits for
 * it, this client opens the app's URL with {@code ?bbjdebug=<token>}, and BBjServices attaches the
 * browser session that brings the token. "Once the server waits" is when
 * {@link DAPClient#connectToServer} completes: LSP4IJ (0.30.1, 0.31.2) completes it when both the
 * {@code launch} and the {@code configurationDone} responses are in, so the breakpoints are set. If
 * either fails, the future fails and no browser opens. The VS Code extension opens the browser at
 * the same point (the {@code configurationDone} response).
 * <p>
 * <b>A session that does not start</b> (e.g. a refused launch): LSP4IJ prints the server's error
 * response in the console itself. When the {@code connectToServer} future fails, LSP4IJ
 * ({@code DAPDebugProcess$1.run}, 0.30.1, 0.31.2) also prints the failure's message; IntelliJ 2025.3's
 * {@code ProgressIndicatorUtils.awaitWithCheckCanceled} rethrows the whole ExecutionException
 * wrapped in a RuntimeException, so that line always starts with Java class names
 * ({@code java.util.concurrent.ExecutionException: ...}; seen 2026-11-27 and again 2026-11-30 with a
 * plain exception of ours). When the future is cancelled, LSP4IJ stops the session and prints
 * nothing. So this client prints its own line ({@link #startFailureMessage}), unless the server's
 * message is already there, and cancels the future.
 * <p>
 * <b>Pause:</b> IntelliJ offers Pause only after the debug process calls
 * {@link XDebugSession#setPauseActionSupported}(true); the default is off (2025.3:
 * {@code XDebugSessionImpl.isPauseActionSupported} reads a flag that starts false). LSP4IJ 0.30.1
 * implements {@code DAPDebugProcess.startPausing()} (sends DAP {@code pause}) but never sets the
 * flag, so without this client no BBj session could be paused (seen 2026-11-30: no Pause while
 * an endless loop ran). Later versions (seen in 0.31.2) set it themselves; this stays while
 * {@link BbjDebugAdapterDescriptor#MIN_LSP4IJ_VERSION} is 0.30.1. The BBj DAP server answers {@code pause}, so this client switches it on
 * once the session has started.
 */
public class BbjDapClient extends DAPClient {

    private static final Logger LOG = Logger.getInstance(BbjDapClient.class);

    private final @NotNull DAPDebugProcess m_debugProcess;
    private final @Nullable String m_browserUrl;

    /** @param browserUrl the DWC/BUI app URL with the debug token, or null for a program the server starts */
    public BbjDapClient(@NotNull DAPDebugProcess debugProcess, @NotNull Map<String, Object> dapParameters,
                        boolean isDebug, @NotNull DebugMode debugMode, @NotNull ServerTrace serverTrace,
                        @Nullable String browserUrl) {
        super(debugProcess, dapParameters, isDebug, debugMode, serverTrace, null);
        m_debugProcess = debugProcess;
        m_browserUrl = browserUrl;
    }

    @Override
    public @NotNull CompletableFuture<Void> connectToServer(@NotNull ProgressIndicator indicator) {
        CompletableFuture<Void> result = new CompletableFuture<>();
        super.connectToServer(indicator).whenComplete((ok, error) -> {
            // result always ends, whatever this callback runs into: a future left open would
            // leave the session hanging.
            try {
                if (error != null) {
                    LOG.info("BBj debugger: session did not start", error);
                    String line = startFailureMessage(error);
                    if (line != null) {
                        m_debugProcess.print(line, ConsoleViewContentType.ERROR_OUTPUT);
                    }
                    // Cancelled, not failed: LSP4IJ then stops the session without printing the
                    // exception (see the class comment).
                    result.cancel(false);
                    return;
                }
                enablePause(m_debugProcess.getSession());
                if (m_browserUrl != null) {
                    openBrowser();
                }
                result.complete(null);
            } catch (Throwable t) {
                LOG.warn("BBj debugger: session start could not be completed", t);
                result.cancel(false);
            }
        });
        return result;
    }

    /** Whether the connect future ended because it was cancelled, possibly wrapped by LSP4IJ. */
    private static boolean isCancellation(@NotNull Throwable error) {
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof CancellationException) {
                return true;
            }
            if (t.getCause() == t) {
                break;
            }
        }
        return false;
    }

    /**
     * The console line for a session that did not start, or null when the server refused a
     * request (LSP4IJ has then already printed the server's message) or the connect was
     * cancelled (the user stopped the session while it connected). Otherwise the innermost
     * cause's message.
     */
    static @Nullable String startFailureMessage(@NotNull Throwable error) {
        if (isCancellation(error)) {
            return null;
        }
        Throwable root = error;
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof ResponseErrorException) {
                return null;
            }
            root = t;
            if (t.getCause() == t) {
                break;
            }
        }
        String message = root.getMessage();
        if (message == null || message.isBlank()) {
            message = root.getClass().getSimpleName();
        }
        return "The BBj debug session did not start: " + message;
    }

    /** Lets IntelliJ offer Pause for this session (see the class comment). */
    static void enablePause(@NotNull XDebugSession session) {
        session.setPauseActionSupported(true);
    }

    private void openBrowser() {
        // The URL carries the debug token, not the secret; logging it is harmless.
        LOG.info("BBj debugger: opening " + m_browserUrl);
        BrowserUtil.browse(m_browserUrl);
    }
}
