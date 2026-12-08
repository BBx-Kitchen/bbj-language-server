package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjFileType;
import com.intellij.execution.ProgramRunnerUtil;
import com.intellij.execution.RunManager;
import com.intellij.execution.RunnerAndConfigurationSettings;
import com.intellij.execution.executors.DefaultDebugExecutor;
import com.intellij.icons.AllIcons;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/**
 * "Debug As BBj Program", next to the "Run As ..." actions in the editor context menu: debugs the
 * current BBj file as a SysConsole/GUI program through the DAP server in BBjServices.
 * <p>
 * It reuses the file's BBj Debug configuration if there is one for a SysConsole/GUI program (so
 * its arguments, working directory and console are kept), and otherwise makes a temporary one,
 * as IntelliJ's own "Debug 'file'" does. DWC and BUI sessions need the app's URL from Enterprise
 * Manager and are started from a BBj Debug configuration with client DWC or BUI.
 * <p>
 * Unlike the Run actions it does not wait for the language server: debugging needs only
 * BBjServices.
 */
public class BbjDebugAction extends AnAction {

    @Override
    public void update(@NotNull AnActionEvent e) {
        e.getPresentation().setEnabledAndVisible(e.getProject() != null && bbjFile(e) != null);
    }

    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() {
        return ActionUpdateThread.BGT;
    }

    @Override
    public void actionPerformed(@NotNull AnActionEvent e) {
        Project project = e.getProject();
        VirtualFile file = bbjFile(e);
        if (project == null || file == null) {
            return;
        }
        ProgramRunnerUtil.executeConfiguration(settingsFor(project, file), DefaultDebugExecutor.getDebugExecutorInstance());
    }

    private static @NotNull RunnerAndConfigurationSettings settingsFor(@NotNull Project project, @NotNull VirtualFile file) {
        RunManager runManager = RunManager.getInstance(project);
        BbjDebugConfigurationType type = BbjDebugConfigurationType.getInstance();
        for (RunnerAndConfigurationSettings s : runManager.getConfigurationSettingsList(type)) {
            if (s.getConfiguration() instanceof BbjDebugRunConfiguration c
                    && BbjDebugLaunch.isSameProgram(file.getPath(), c.getOptions().getProgram())
                    && !c.getOptions().getClient().isWeb()) {
                runManager.setSelectedConfiguration(s);
                return s;
            }
        }
        RunnerAndConfigurationSettings s = runManager.createConfiguration(file.getName(), type.getFactory());
        ((BbjDebugRunConfiguration) s.getConfiguration()).getOptions().setProgram(file.getPath());
        runManager.setTemporaryConfiguration(s);
        return s;
    }

    private static @Nullable VirtualFile bbjFile(@NotNull AnActionEvent e) {
        VirtualFile file = e.getData(CommonDataKeys.VIRTUAL_FILE);
        return file != null && !file.isDirectory() && file.getFileType() == BbjFileType.INSTANCE ? file : null;
    }
}
