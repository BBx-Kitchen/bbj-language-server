package com.basis.bbj.intellij.debug;

import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.progress.ProgressIndicator;
import com.redhat.devtools.lsp4ij.dap.DAPDebugProcess;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.dap.client.DAPClient;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.eclipse.lsp4j.jsonrpc.ResponseErrorException;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * The DAP client of a top-level BBj debug session (child sessions from {@code startDebugging} get
 * LSP4IJ's own client, {@link BbjDebugAdapterDescriptor#createClient}).
 * <p>
 * <b>DWC and BUI:</b> the browser starts the program, not the DAP server: once the server waits for
 * it, this client opens the app's URL with {@code ?bbjdebug=<token>}, and BBjServices attaches the
 * browser session that brings the token. "Once the server waits" is when
 * {@link DAPClient#connectToServer} completes: LSP4IJ (0.30.1) completes it when both the
 * {@code launch} and the {@code configurationDone} responses are in, so the breakpoints are set. If
 * either fails, the future fails and no browser opens. The VS Code extension opens the browser at
 * the same point (the {@code configurationDone} response).
 * <p>
 * <b>A refused launch:</b> LSP4IJ prints the server's error response in the console itself, then
 * prints the message of the exception the {@code connectToServer} future failed with. IntelliJ's
 * {@code ProgressIndicatorUtils.awaitWithCheckCanceled} rethrows that cause, wrapped in a
 * RuntimeException when it is checked, so the console showed a line such as
 * {@code java.util.concurrent.ExecutionException: org.eclipse.lsp4j.jsonrpc.ResponseErrorException: ...}.
 * This client fails the future with {@link BbjDebugStartException} instead, whose message names no
 * Java classes ({@link #startFailureMessage}).
 */
public class BbjDapClient extends DAPClient {

    private static final Logger LOG = Logger.getInstance(BbjDapClient.class);

    private final @Nullable String m_browserUrl;

    /** @param browserUrl the DWC/BUI app URL with the debug token, or null for a program the server starts */
    public BbjDapClient(@NotNull DAPDebugProcess debugProcess, @NotNull Map<String, Object> dapParameters,
                        boolean isDebug, @NotNull DebugMode debugMode, @NotNull ServerTrace serverTrace,
                        @Nullable String browserUrl) {
        super(debugProcess, dapParameters, isDebug, debugMode, serverTrace, null);
        m_browserUrl = browserUrl;
    }

    @Override
    public @NotNull CompletableFuture<Void> connectToServer(@NotNull ProgressIndicator indicator) {
        CompletableFuture<Void> result = new CompletableFuture<>();
        super.connectToServer(indicator).whenComplete((ok, error) -> {
            if (error != null) {
                LOG.info("BBj debugger: session did not start", error);
                result.completeExceptionally(new BbjDebugStartException(startFailureMessage(error), error));
                return;
            }
            if (m_browserUrl != null) {
                openBrowser();
            }
            result.complete(null);
        });
        return result;
    }

    /**
     * The console line for a session that did not start. When the server refused a request, LSP4IJ
     * has already printed the server's message, so this line only says that the session did not
     * start; otherwise it gives the innermost cause's message.
     */
    static @NotNull String startFailureMessage(@NotNull Throwable error) {
        Throwable root = error;
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof ResponseErrorException) {
                return "The BBj debug session did not start (see the message above).";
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

    private void openBrowser() {
        // The URL carries the debug token, not the secret; logging it is harmless.
        LOG.info("BBj debugger: opening " + m_browserUrl);
        BrowserUtil.browse(m_browserUrl);
    }

    /** A debug session that did not start; unchecked, so IntelliJ rethrows it without wrapping. */
    static final class BbjDebugStartException extends RuntimeException {
        BbjDebugStartException(@NotNull String message, @NotNull Throwable cause) {
            super(message, cause);
        }
    }
}
