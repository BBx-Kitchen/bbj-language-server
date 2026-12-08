package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjSettings;
import com.intellij.execution.configurations.ConfigurationFactory;
import com.intellij.execution.configurations.RunConfiguration;
import com.intellij.execution.configurations.RuntimeConfigurationError;
import com.intellij.execution.configurations.RuntimeConfigurationException;
import com.intellij.execution.executors.DefaultDebugExecutor;
import com.intellij.execution.runners.RunConfigurationWithSuppressedDefaultRunAction;
import com.intellij.openapi.options.SettingsEditor;
import com.intellij.openapi.project.Project;
import com.redhat.devtools.lsp4ij.dap.DebugAdapterManager;
import com.redhat.devtools.lsp4ij.dap.configurations.DAPRunConfigurationBase;
import com.redhat.devtools.lsp4ij.dap.definitions.DebugAdapterServerDefinition;
import org.jetbrains.annotations.NotNull;

import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;

/**
 * A "BBj Debug" run configuration: one BBj program debugged through the DAP server in
 * BBjServices. LSP4IJ runs the session; {@link BbjDebugAdapterDescriptor} connects it.
 * <p>
 * Debug only: the Run executor would send {@code launch} with {@code noDebug: true}, which the
 * BBj DAP server does not honour yet, so a "Run" would still stop at breakpoints. Running stays
 * with the existing "Run As BBj/BUI/DWC Program" actions.
 * <p>
 * {@link #canRun} keeps LSP4IJ's runner to Debug, but IntelliJ's fallback
 * {@code DefaultRunProgramRunner} takes every configuration for Run unless it carries
 * {@link RunConfigurationWithSuppressedDefaultRunAction}. Without the marker, Run was offered and
 * started an empty session that never connected and never ended (seen in runIde, 2026-11-27).
 */
public class BbjDebugRunConfiguration extends DAPRunConfigurationBase<BbjDebugRunConfigurationOptions>
        implements RunConfigurationWithSuppressedDefaultRunAction {

    protected BbjDebugRunConfiguration(@NotNull Project project, @NotNull ConfigurationFactory factory,
                                       @NotNull String name) {
        super(project, factory, name);
    }

    @Override
    protected @NotNull BbjDebugRunConfigurationOptions getOptions() {
        return (BbjDebugRunConfigurationOptions) super.getOptions();
    }

    @Override
    protected DebugAdapterServerDefinition getDebugAdapterServer() {
        return DebugAdapterManager.getInstance().getDebugAdapterServerById(BbjDebugAdapterDescriptorFactory.SERVER_ID);
    }

    @Override
    public @NotNull SettingsEditor<? extends RunConfiguration> getConfigurationEditor() {
        return new BbjDebugSettingsEditor(getProject());
    }

    @Override
    public boolean canRun(@NotNull String executorId) {
        return DefaultDebugExecutor.EXECUTOR_ID.equals(executorId);
    }

    @Override
    public void checkConfiguration() throws RuntimeConfigurationException {
        BbjDebugRunConfigurationOptions o = getOptions();
        String program = o.getProgram();
        if (program == null || program.isBlank()) {
            throw new RuntimeConfigurationError("Choose the BBj program to debug.");
        }
        if (!Files.isRegularFile(toPath(program, "Program"))) {
            throw new RuntimeConfigurationError("Program not found: " + program);
        }
        String home = BbjSettings.getInstance().getState().bbjHomePath;
        if (home == null || home.isBlank()) {
            throw new RuntimeConfigurationError("BBj home is not set (Settings > Languages & Frameworks > BBj).");
        }
        checkClientFields(o);
    }

    /**
     * The fields of the chosen client. Working directory and config.bbx only for client BBJ: for
     * DWC and BUI the form disables them and the launch does not send them.
     */
    static void checkClientFields(@NotNull BbjDebugRunConfigurationOptions o) throws RuntimeConfigurationError {
        if (o.getClient().isWeb()) {
            String url = o.getAppUrl();
            if (url == null || !url.matches("(?i)https?://.+")) {
                throw new RuntimeConfigurationError("A " + o.getClient() + " debug session needs the app's URL from "
                    + "Enterprise Manager, for example http://localhost:8888/webapp/hello (DWC) or "
                    + "http://localhost:8888/apps/hello (BUI).");
            }
            return;
        }
        String cwd = o.getWorkingDirectory();
        if (cwd != null && !cwd.isBlank() && !Files.isDirectory(toPath(cwd, "Working directory"))) {
            throw new RuntimeConfigurationError("Working directory not found: " + cwd);
        }
        String config = o.getConfigPath();
        if (config != null && !config.isBlank() && !Files.isRegularFile(toPath(config, "config.bbx"))) {
            throw new RuntimeConfigurationError("config.bbx not found: " + config);
        }
    }

    /** {@link Path#of} on text the user typed; a malformed path is a configuration error naming the field. */
    static @NotNull Path toPath(@NotNull String text, @NotNull String field) throws RuntimeConfigurationError {
        try {
            return Path.of(text);
        } catch (InvalidPathException e) {
            throw new RuntimeConfigurationError(field + " is not a valid path: " + text + " (" + e.getReason() + ")");
        }
    }
}
