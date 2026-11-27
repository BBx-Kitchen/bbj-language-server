package com.basis.bbj.intellij.debug;

import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.progress.ProgressIndicator;
import com.redhat.devtools.lsp4ij.dap.DAPDebugProcess;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.dap.client.DAPClient;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.jetbrains.annotations.NotNull;

import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * The DAP client of a DWC or BUI debug session. The browser starts the program, not the DAP
 * server: once the server waits for it, this client opens the app's URL with
 * {@code ?bbjdebug=<token>}, and BBjServices attaches the browser session that brings the token.
 * <p>
 * "Once the server waits" is when {@link DAPClient#connectToServer} completes: LSP4IJ (0.30.1)
 * completes it when both the {@code launch} and the {@code configurationDone} responses are in,
 * so the breakpoints are set. If either fails, the future fails and no browser opens. The VS Code
 * extension opens the browser at the same point (the {@code configurationDone} response).
 * <p>
 * Only for the top session: child sessions ({@code startDebugging}) get LSP4IJ's own client
 * ({@link BbjDebugAdapterDescriptor#createClient}).
 */
public class BbjDapClient extends DAPClient {

    private static final Logger LOG = Logger.getInstance(BbjDapClient.class);

    private final String m_browserUrl;

    public BbjDapClient(@NotNull DAPDebugProcess debugProcess, @NotNull Map<String, Object> dapParameters,
                        boolean isDebug, @NotNull DebugMode debugMode, @NotNull ServerTrace serverTrace,
                        @NotNull String browserUrl) {
        super(debugProcess, dapParameters, isDebug, debugMode, serverTrace, null);
        m_browserUrl = browserUrl;
    }

    @Override
    public @NotNull CompletableFuture<Void> connectToServer(@NotNull ProgressIndicator indicator) {
        return super.connectToServer(indicator).thenRun(this::openBrowser);
    }

    private void openBrowser() {
        // The URL carries the debug token, not the secret; logging it is harmless.
        LOG.info("BBj debugger: opening " + m_browserUrl);
        BrowserUtil.browse(m_browserUrl);
    }
}
