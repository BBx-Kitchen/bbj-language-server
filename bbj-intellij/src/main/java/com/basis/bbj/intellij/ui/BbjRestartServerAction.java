package com.basis.bbj.intellij.ui;

import com.basis.bbj.intellij.BbjIcons;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.Project;
import org.jetbrains.annotations.NotNull;

/**
 * Tools menu action to restart the BBj language server of the project.
 * <p>
 * Visible and enabled whenever a project is open. It acts on the project's server, not on a
 * file, so it does not depend on which component has the focus (it used to hide while the focus
 * was in a tool window such as the debugger). It does not depend on the server state either: a
 * restart is needed most when the server has crashed or hangs.
 */
public final class BbjRestartServerAction extends AnAction {

    public BbjRestartServerAction() {
        super("Restart BBj Language Server", "Restart the BBj language server", BbjIcons.FILE);
    }

    @Override
    public void actionPerformed(@NotNull AnActionEvent e) {
        Project project = e.getProject();
        if (project == null) {
            return;
        }
        BbjServerService.getInstance(project).requestRestart(0);
    }

    @Override
    public void update(@NotNull AnActionEvent e) {
        e.getPresentation().setEnabledAndVisible(e.getProject() != null);
    }

    /** update() only reads the project from the data context, so it runs off the EDT. */
    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() {
        return ActionUpdateThread.BGT;
    }
}
