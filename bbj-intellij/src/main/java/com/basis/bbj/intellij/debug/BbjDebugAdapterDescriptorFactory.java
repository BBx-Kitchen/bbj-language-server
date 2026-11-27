package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjFileType;
import com.intellij.execution.configurations.RunConfiguration;
import com.intellij.execution.configurations.RunConfigurationOptions;
import com.intellij.execution.executors.DefaultDebugExecutor;
import com.intellij.execution.runners.ExecutionEnvironment;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterDescriptor;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterDescriptorFactory;
import org.jetbrains.annotations.NotNull;

/**
 * Registers the BBj DAP server with LSP4IJ (extension {@code debugAdapterServer}, id
 * {@value #SERVER_ID}) and says which files it debugs: BBj programs. One descriptor is made per
 * debug session.
 */
public class BbjDebugAdapterDescriptorFactory extends DebugAdapterDescriptorFactory {

    /** The debugAdapterServer id in plugin.xml. */
    public static final String SERVER_ID = "bbj";

    @Override
    public @NotNull DebugAdapterDescriptor createDebugAdapterDescriptor(@NotNull RunConfigurationOptions options,
                                                                        @NotNull ExecutionEnvironment environment) {
        return new BbjDebugAdapterDescriptor(options, environment, getServerDefinition());
    }

    /** Breakpoints are allowed, and kept valid during a session, in BBj programs. */
    @Override
    public boolean isDebuggableFile(@NotNull VirtualFile file, @NotNull Project project) {
        return file.getFileType() == BbjFileType.INSTANCE;
    }

    /**
     * Keeps LSP4IJ's generic run configuration producer away from BBj files: a BBj file gets a
     * BBj Debug configuration ({@link BbjDebugRunConfigurationProducer}), not a generic DAP one.
     */
    @Override
    public boolean prepareConfiguration(@NotNull RunConfiguration configuration, @NotNull VirtualFile file,
                                        @NotNull Project project) {
        return false;
    }

    /** Debug only; see {@link BbjDebugRunConfiguration}. */
    @Override
    public boolean canRun(@NotNull String executorId) {
        return DefaultDebugExecutor.EXECUTOR_ID.equals(executorId);
    }
}
