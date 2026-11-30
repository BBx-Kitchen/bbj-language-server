package com.basis.bbj.intellij.debug;

import com.intellij.execution.ExecutionException;
import com.intellij.execution.configurations.RunConfigurationOptions;
import com.intellij.execution.runners.ExecutionEnvironment;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class BbjDebugAdapterDescriptorTest {

    @Test
    void theTraceNeverGoesAboveMessagesSoTheSecretIsNotPrinted() {
        assertEquals(ServerTrace.messages, BbjDebugAdapterDescriptor.capTrace(ServerTrace.verbose));
        assertEquals(ServerTrace.messages, BbjDebugAdapterDescriptor.capTrace(ServerTrace.messages));
        assertEquals(ServerTrace.off, BbjDebugAdapterDescriptor.capTrace(ServerTrace.off));
    }

    @Test
    void aGenericDapConfigurationThatNamesOurServerIsRefusedWithAMessage() {
        // LSP4IJ's generic "Debug Adapter Protocol" configuration brings its own options type.
        BbjDebugAdapterDescriptor d = new BbjDebugAdapterDescriptor(new RunConfigurationOptions(),
            new ExecutionEnvironment(), null);
        ExecutionException ex = assertThrows(ExecutionException.class, d::startServer);
        assertEquals(BbjDebugAdapterDescriptor.GENERIC_CONFIGURATION_MESSAGE, ex.getMessage());
        // getServerReadyConfig cannot throw; it keeps the error for startServer and returns a placeholder.
        assertEquals(0, d.getServerReadyConfig(DebugMode.LAUNCH).getPort());
    }

    @Test
    void everyTraceLevelIsKnown() {
        // A new level above verbose would need its own decision in capTrace.
        assertEquals(3, ServerTrace.values().length);
    }
}
