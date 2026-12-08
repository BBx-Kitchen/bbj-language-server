package com.basis.bbj.intellij.debug;

import com.intellij.execution.ExecutionException;
import com.intellij.execution.configurations.RuntimeConfigurationError;
import com.intellij.execution.runners.RunConfigurationWithSuppressedDefaultRunAction;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The BBj Debug configuration is Debug only, also for IntelliJ's fallback Run runner. */
class BbjDebugRunConfigurationTest {

    @Test
    void theDefaultRunRunnerIsSuppressed() {
        // DefaultRunProgramRunner accepts every configuration for the Run executor unless it
        // implements this marker; without it, Run started an empty session that never ended.
        assertTrue(RunConfigurationWithSuppressedDefaultRunAction.class.isAssignableFrom(BbjDebugRunConfiguration.class),
            "BbjDebugRunConfiguration must implement RunConfigurationWithSuppressedDefaultRunAction");
    }

    @Test
    void webClientsIgnoreTheDisabledWorkingDirectoryAndConfigFields() throws Exception {
        BbjDebugRunConfigurationOptions o = new BbjDebugRunConfigurationOptions();
        o.setWorkingDirectory("/no/such/dir");
        o.setConfigPath("/no/such/config.bbx");
        o.setAppUrl("http://localhost:8888/webapp/hello");
        for (BbjDebugLaunch.Client web : new BbjDebugLaunch.Client[] {BbjDebugLaunch.Client.DWC, BbjDebugLaunch.Client.BUI}) {
            o.setClient(web);
            BbjDebugRunConfiguration.checkClientFields(o);
        }
        o.setClient(BbjDebugLaunch.Client.BBJ);
        RuntimeConfigurationError ex = assertThrows(RuntimeConfigurationError.class,
            () -> BbjDebugRunConfiguration.checkClientFields(o));
        String message = ex.getMessageHtml().toString();
        assertTrue(message.startsWith("Working directory not found"), message);
    }

    @Test
    void aMalformedPathIsAnErrorNamingTheFieldNotAnException() {
        RuntimeConfigurationError config = assertThrows(RuntimeConfigurationError.class,
            () -> BbjDebugRunConfiguration.toPath("bad\0path", "Working directory"));
        String message = config.getMessageHtml().toString();
        assertTrue(message.startsWith("Working directory is not a valid path"), message);
        ExecutionException launch = assertThrows(ExecutionException.class,
            () -> BbjDebugAdapterDescriptor.toPath("bad\0path", "Program"));
        assertTrue(launch.getMessage().startsWith("Program is not a valid path"), launch.getMessage());
    }
}
