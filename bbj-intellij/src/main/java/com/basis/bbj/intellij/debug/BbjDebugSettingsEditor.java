package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjFileType;
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory;
import com.intellij.openapi.options.SettingsEditor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.ComboBox;
import com.intellij.openapi.ui.TextBrowseFolderListener;
import com.intellij.openapi.ui.TextFieldWithBrowseButton;
import com.intellij.ui.components.JBCheckBox;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.components.JBTextField;
import com.intellij.util.ui.FormBuilder;
import com.intellij.util.ui.UIUtil;
import org.jetbrains.annotations.NotNull;

import javax.swing.JComponent;
import javax.swing.JPanel;

/** The form of a BBj Debug run configuration. */
public class BbjDebugSettingsEditor extends SettingsEditor<BbjDebugRunConfiguration> {

    private final TextFieldWithBrowseButton m_program = new TextFieldWithBrowseButton();
    private final JBTextField m_args = new JBTextField();
    private final TextFieldWithBrowseButton m_workingDirectory = new TextFieldWithBrowseButton();
    private final TextFieldWithBrowseButton m_config = new TextFieldWithBrowseButton();
    private final JBCheckBox m_stopOnEntry = new JBCheckBox("Stop at the first statement");
    private final ComboBox<BbjDebugLaunch.Console> m_console = new ComboBox<>(BbjDebugLaunch.Console.values());
    private final ComboBox<BbjDebugLaunch.Client> m_client = new ComboBox<>(BbjDebugLaunch.Client.values());
    private final JBTextField m_appUrl = new JBTextField();
    private final JPanel m_panel;

    public BbjDebugSettingsEditor(@NotNull Project project) {
        // Every extension of the BBj file type (plugin.xml: bbj, bbjt, src, bbx), not only .bbj.
        m_program.addBrowseFolderListener(new TextBrowseFolderListener(
            FileChooserDescriptorFactory.singleFile()
                .withFileFilter(f -> f.getFileType() == BbjFileType.INSTANCE)
                .withTitle("BBj Program"), project));
        m_workingDirectory.addBrowseFolderListener(new TextBrowseFolderListener(
            FileChooserDescriptorFactory.createSingleFolderDescriptor().withTitle("Working Directory"), project));
        m_config.addBrowseFolderListener(new TextBrowseFolderListener(
            FileChooserDescriptorFactory.singleFile().withTitle("config.bbx"), project));
        // A subclass, not SimpleListCellRenderer.create(...): both create forms are scheduled for
        // removal (plugin verifier, IntelliJ 2026.2 and 2026.3).
        m_console.setRenderer(new com.intellij.ui.SimpleListCellRenderer<BbjDebugLaunch.Console>() {
            @Override
            public void customize(@NotNull javax.swing.JList<? extends BbjDebugLaunch.Console> list,
                                  BbjDebugLaunch.Console c, int index, boolean selected, boolean hasFocus) {
                setText(c == null ? ""
                    : c == BbjDebugLaunch.Console.IO ? "IDE Debug console (no window; no GUI, no INPUT)"
                    : "SysConsole window (as a plain bbj run)");
            }
        });
        m_client.setRenderer(new com.intellij.ui.SimpleListCellRenderer<BbjDebugLaunch.Client>() {
            @Override
            public void customize(@NotNull javax.swing.JList<? extends BbjDebugLaunch.Client> list,
                                  BbjDebugLaunch.Client c, int index, boolean selected, boolean hasFocus) {
                setText(c == null ? "" : switch (c) {
                    case BBJ -> "BBj (SysConsole or GUI, started by BBjServices)";
                    case DWC -> "DWC (browser)";
                    case BUI -> "BUI (browser)";
                });
            }
        });
        m_appUrl.getEmptyText().setText("http://localhost:8888/webapp/myapp (DWC) or .../apps/myapp (BUI)");
        m_workingDirectory.getTextField().setToolTipText("Empty: the project directory if the program is in the "
            + "project, else the program's directory (as Run As BBj Program)");
        m_config.getTextField().setToolTipText("Empty: the config path from the BBj settings, else BBj's own config.bbx");
        m_client.addActionListener(e -> updateEnabled());

        m_panel = FormBuilder.createFormBuilder()
            .addLabeledComponent("Program:", m_program)
            .addLabeledComponent("Program arguments:", m_args)
            .addLabeledComponent("Working directory:", m_workingDirectory)
            .addLabeledComponent("config.bbx:", m_config)
            .addLabeledComponent("Console:", m_console)
            .addComponent(m_stopOnEntry)
            .addSeparator()
            .addLabeledComponent("Client:", m_client)
            .addLabeledComponent("App URL (DWC/BUI):", m_appUrl)
            .addComponent(new JBLabel("DWC and BUI apps must exist in Enterprise Manager; the browser opens "
                + "once the breakpoints are set.", UIUtil.ComponentStyle.SMALL, UIUtil.FontColor.BRIGHTER))
            .addComponentFillVertically(new JPanel(), 0)
            .getPanel();
    }

    private void updateEnabled() {
        boolean web = m_client.getItem() != null && m_client.getItem().isWeb();
        m_appUrl.setEnabled(web);
        m_args.setEnabled(!web);
        m_workingDirectory.setEnabled(!web);
        m_config.setEnabled(!web);
        m_console.setEnabled(!web);
    }

    @Override
    protected void resetEditorFrom(@NotNull BbjDebugRunConfiguration configuration) {
        BbjDebugRunConfigurationOptions o = configuration.getOptions();
        m_program.setText(o.getProgram());
        m_args.setText(o.getProgramArgs());
        m_workingDirectory.setText(o.getWorkingDirectory());
        m_config.setText(o.getConfigPath());
        m_stopOnEntry.setSelected(o.isStopOnEntry());
        m_console.setItem(o.getConsole());
        m_client.setItem(o.getClient());
        m_appUrl.setText(o.getAppUrl());
        updateEnabled();
    }

    @Override
    protected void applyEditorTo(@NotNull BbjDebugRunConfiguration configuration) {
        BbjDebugRunConfigurationOptions o = configuration.getOptions();
        o.setProgram(m_program.getText().trim());
        o.setProgramArgs(m_args.getText());
        o.setWorkingDirectory(m_workingDirectory.getText().trim());
        o.setConfigPath(m_config.getText().trim());
        o.setStopOnEntry(m_stopOnEntry.isSelected());
        o.setConsole(m_console.getItem());
        o.setClient(m_client.getItem());
        o.setAppUrl(m_appUrl.getText().trim());
    }

    @Override
    protected @NotNull JComponent createEditor() {
        return m_panel;
    }
}
