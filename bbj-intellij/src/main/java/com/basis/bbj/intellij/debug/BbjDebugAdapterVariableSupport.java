package com.basis.bbj.intellij.debug;

import com.intellij.openapi.editor.Document;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.TextRange;
import com.intellij.openapi.vfs.VirtualFile;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterVariableSupport;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/**
 * BBj's rules for the text a debug hover evaluates ({@link BbjHoverExpression}), in place of
 * LSP4IJ's default, which drops {@code !}, {@code %} and subscripts: hovering over {@code cust!}
 * evaluated the numeric variable {@code cust}.
 */
public class BbjDebugAdapterVariableSupport extends DebugAdapterVariableSupport {

    /** The range of {@link BbjHoverExpression#at} in document coordinates, or null for no hover. */
    static @Nullable TextRange hoverRange(@NotNull Document p_document, int p_offset) {
        if (p_offset < 0 || p_offset > p_document.getTextLength()) {
            return null;
        }
        int line = p_document.getLineNumber(p_offset);
        int lineStart = p_document.getLineStartOffset(line);
        String text = p_document.getCharsSequence().subSequence(lineStart, p_document.getLineEndOffset(line)).toString();
        BbjHoverExpression.Range r = BbjHoverExpression.at(text, p_offset - lineStart);
        return r == null ? null : new TextRange(lineStart + r.start(), lineStart + r.end());
    }

    @Override
    protected @Nullable TextRange getTextRange(@NotNull Project p_project, @NotNull VirtualFile p_file,
                                               @NotNull Document p_document, int p_offset,
                                               boolean p_sideEffectsAllowed) {
        return hoverRange(p_document, p_offset);
    }
}
