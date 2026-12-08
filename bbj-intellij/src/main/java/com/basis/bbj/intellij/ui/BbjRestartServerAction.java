package com.basis.bbj.intellij.ui;

import com.basis.bbj.intellij.BbjFileType;
import com.basis.bbj.intellij.BbjIcons;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.DumbService;
import com.intellij.openapi.project.IndexNotReadyException;
import com.intellij.openapi.project.Project;
import com.intellij.psi.search.FileTypeIndex;
import com.intellij.psi.search.GlobalSearchScope;
import org.jetbrains.annotations.NotNull;

import java.util.function.BooleanSupplier;

/**
 * Tools menu action to restart the BBj language server of the project.
 * <p>
 * Visible whenever a project is open. It acts on the project's server, not on a file, so it does
 * not depend on which component has the focus (it used to hide while the focus was in a tool
 * window such as the debugger). It does not depend on the server's current state either: a
 * restart is needed most when the server has crashed or hangs.
 * <p>
 * Enabled only in a BBj project: one whose language server was started at least once
 * ({@link BbjServerService#wasServerEverStarted}), or that contains BBj files (Kevin, 2026-11-30;
 * before, it was enabled in every project).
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
        Project project = e.getProject();
        e.getPresentation().setVisible(project != null);
        e.getPresentation().setEnabled(project != null && isBbjProject(project));
    }

    /**
     * update() reads the data context, a flag and the file type index (in the read action the
     * platform holds for a BGT update), so it runs off the EDT; on the EDT a slow update logs a
     * SEVERE.
     */
    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() {
        return ActionUpdateThread.BGT;
    }

    private static boolean isBbjProject(@NotNull Project project) {
        // getServiceIfCreated: a project without BBj never gets the service from a menu update.
        BbjServerService service = project.getServiceIfCreated(BbjServerService.class);
        return isRestartEnabled(service != null && service.wasServerEverStarted(),
            DumbService.isDumb(project), () -> {
                try {
                    return FileTypeIndex.containsFileOfType(BbjFileType.INSTANCE, GlobalSearchScope.projectScope(project));
                } catch (IndexNotReadyException e) {
                    return false;
                }
            });
    }

    /**
     * Enabled if the server was started once; otherwise only if the project has BBj files, which
     * is asked of the index only outside dumb mode (the index is not ready then).
     */
    static boolean isRestartEnabled(boolean serverEverStarted, boolean dumb, @NotNull BooleanSupplier hasBbjFiles) {
        if (serverEverStarted) {
            return true;
        }
        return !dumb && hasBbjFiles.getAsBoolean();
    }
}
