package com.basis.bbj.intellij.debug;

import com.intellij.execution.ExecutionException;
import com.intellij.execution.configurations.RunConfigurationOptions;
import com.intellij.execution.runners.ExecutionEnvironment;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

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
    void theInstalledLsp4ijVersionIsReadFromItsOwnJar() {
        // LSP4IJ is on the test classpath as its jar, as in the IDE.
        assertEquals("0.31.2", BbjDebugAdapterDescriptor.lsp4ijVersion());
        assertEquals("1.2.3", BbjDebugAdapterDescriptor.versionFromPluginXml(
            "<idea-plugin><id>x</id><version> 1.2.3 </version></idea-plugin>"));
        assertEquals(null, BbjDebugAdapterDescriptor.versionFromPluginXml("<idea-plugin/>"));
    }

    @Test
    void theOldestSupportedLsp4ijIsTheOneTheChangeNotesName() throws Exception {
        String script = java.nio.file.Files.readString(java.nio.file.Path.of("build.gradle.kts"));
        assertTrue(script.contains("val minLsp4ijVersion = \"" + BbjDebugAdapterDescriptor.MIN_LSP4IJ_VERSION + "\""),
            "minLsp4ijVersion in build.gradle.kts and MIN_LSP4IJ_VERSION must be the same");
    }

    @Test
    void lsp4ijVersionsAreComparedNumerically() {
        assertTrue(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.30.1"));
        assertTrue(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.30.2"));
        assertTrue(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.31.0"));
        assertTrue(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("1.0.0"));
        assertTrue(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.100.0"));
        assertFalse(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.30.0"));
        assertFalse(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.21.0"));
        assertFalse(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.4.0"));
        assertFalse(BbjDebugAdapterDescriptor.isSupportedLsp4ijVersion("0.30"));
    }

    @Test
    void everyTraceLevelIsKnown() {
        // A new level above verbose would need its own decision in capTrace.
        assertEquals(3, ServerTrace.values().length);
    }
}
