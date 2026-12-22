import { AstNode, AstUtils, CstNode, DocumentationProvider, isJSDoc, LangiumDocument, parseJSDoc } from "langium";
import { findLeafNodeAtOffset } from "./bbj-validator.js";
import { AstNodeHoverProvider } from "langium/lsp";
import { Hover, HoverParams } from "vscode-languageserver";
import { getFQNFullname, MethodData, toMethodData } from "./bbj-nodedescription-provider.js";
import { ClassMember, JavaMethod, isBBjClassMember, isBbjClass, isClass, isConstructorCall, isDocumented, isFieldDecl, isJavaClass, isJavaField, isJavaMethod, isLibEventType, isLibMember, isMemberCall, isMethodCall, isMethodDecl, isNamedElement } from "./generated/ast.js";
import { JavadocProvider, MethodDoc, isMethodDoc } from "./java-javadoc.js";
import { CommentProvider } from "langium";
import { TypeInferer } from "./bbj-type-inferer.js";
import { BBjServices } from "./bbj-module.js";
import { escapeJavadocMarkdown, escapeMarkdown, MAX_JAVADOC_LENGTH, MAX_JAVA_IDENTIFIER_LENGTH, truncateText } from "./java-peer-guard.js";
import { logger } from './logger.js';
import { detectSetOptsShape, setoptsHoverMarkdown, setoptsHoverTarget } from "./setopts-code-scanner.js";
import { findRunCallTargetAtLeaf, resolveRunCallPath, runCallHoverMarkdown, type RunCallResolutionContext } from "./run-call-target.js";
import type { BBjWorkspaceManager } from "./bbj-ws-manager.js";
import { getFunctionReference, readSimpleName } from "./utils.js";
import { argumentTypeOf, bestOverloadCandidates, overloadCandidates } from "./bbj-overload-selector.js";
import { variableHover } from "./bbj-variable-hover.js";
import { isBbjConstructor, isOnConstructorClass, selectedConstructor } from "./bbj-constructors.js";

export class BBjHoverProvider extends AstNodeHoverProvider {
    protected readonly documentationProvider: DocumentationProvider;
    protected readonly javadocProvider: JavadocProvider;
    protected readonly commentProvider: CommentProvider;
    protected readonly typeInferer: TypeInferer;
    private readonly runCallContext: RunCallResolutionContext;

    // Track reference context for inherited field detection
    private referenceCstNode?: CstNode;

    constructor(services: BBjServices) {
        super(services);
        this.javadocProvider = services.java.JavadocProvider;
        this.documentationProvider = services.documentation.DocumentationProvider;
        this.commentProvider = services.documentation.CommentProvider;
        this.typeInferer = services.types.Inferer;
        this.runCallContext = {
            langiumDocuments: services.shared.workspace.LangiumDocuments,
            fileSystemProvider: services.shared.workspace.FileSystemProvider,
            workspaceManager: services.shared.workspace.WorkspaceManager as BBjWorkspaceManager
        };
    }

    override async getHoverContent(document: LangiumDocument, params: HoverParams): Promise<Hover | undefined> {
        const rootNode = document.parseResult?.value?.$cstNode;
        if (!rootNode) {
            return undefined;
        }
        const offset = document.textDocument.offsetAt(params.position);
        const cstNode = findLeafNodeAtOffset(rootNode, offset);

        if (cstNode && cstNode.offset + cstNode.length > offset) {
            // SETOPTS-in-code decode (#475, DISC-05): a hex `StringLiteral` (or the `SETOPTS`
            // keyword itself) resolves to no declaration, so `References.findDeclarations`
            // never reaches `getAstNodeHoverContent` for it — this branch must live here,
            // before the declaration-resolution path, not inside that hook.
            const setOptsTarget = setoptsHoverTarget(cstNode);
            if (setOptsTarget) {
                const shape = detectSetOptsShape(setOptsTarget);
                if (shape) {
                    return { contents: { kind: 'markdown', value: setoptsHoverMarkdown(shape) } };
                }
            }
            // RUN/CALL file literal (#663): a string literal has no declaration, so
            // `References.findDeclarations` never reaches `getAstNodeHoverContent` for it —
            // this branch must live here, before the declaration-resolution path, not inside
            // that hook. Not gated on typeResolutionWarningsEnabled or project context: hover
            // is a navigation aid, not a diagnostic.
            const runCallTarget = findRunCallTargetAtLeaf(cstNode);
            if (runCallTarget) {
                const resolvedUri = resolveRunCallPath(runCallTarget.path, document.uri, this.runCallContext);
                return { contents: { kind: 'markdown', value: runCallHoverMarkdown(runCallTarget.path, resolvedUri) } };
            }
            // Store reference context for inherited field detection
            this.referenceCstNode = cstNode;
            try {
                return await super.getHoverContent(document, params);
            } catch (e) {
                // A hover computation error must never surface as a failed LSP request
                // (the user just sees repeated "textDocument/hover failed" noise). Log
                // the stack for diagnosis and degrade gracefully to "no hover".
                logger.warn(`Hover failed at offset ${offset}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
                return undefined;
            } finally {
                this.referenceCstNode = undefined;
            }
        }
        return undefined;
    }

    protected override async getAstNodeHoverContent(linked: AstNode): Promise<string | undefined> {
        const node = this.selectOverload(linked);
        const header = documentationHeader(node)

        // Check if this is an inherited field or method
        let inheritedFrom: string | undefined;
        if ((isFieldDecl(node) || isMethodDecl(node)) && this.referenceCstNode) {
            const referenceNode = this.referenceCstNode.astNode;
            if (referenceNode && isMemberCall(referenceNode.$container)) {
                const memberCall = referenceNode.$container;
                // Get the type of the receiver to determine the accessing class
                const receiverType = this.typeInferer.getType(memberCall.receiver);
                const declaringClass = node.$container;

                // Check if field is inherited (accessed from subclass, defined in superclass)
                if (receiverType && isBbjClass(receiverType) && isClass(declaringClass) && receiverType !== declaringClass) {
                    inheritedFrom = declaringClass.name;
                }
            }
        }

        if (isBbjClass(node) || isBBjClassMember(node)) {
            const comments = this.getAstNodeComments(node);
            let content = comments;
            if (inheritedFrom) {
                const inheritedText = `\n\n_inherited from ${inheritedFrom}_`;
                content = content ? content + inheritedText : inheritedText;
            }
            if (content) {
                return this.createMarkdownContent(header, content);
            } else if (inheritedFrom) {
                return this.createMarkdownContent(header, `_inherited from ${inheritedFrom}_`);
            }
        } else if (isDocumented(node) && isNamedElement(node)) {
            let javaDoc: { signature?: string, javadoc: string } | undefined = node.docu
            if (!javaDoc && this.javadocProvider.isInitialized()) {
                const documentation = await this.javadocProvider.getDocumentation(node);
                // Bounded before it is rendered (issue #524): the javadoc-file fallback reads
                // an installed javadoc file, which can be arbitrarily large.
                const javadocContent = typeof documentation?.docu === 'string'
                    ? truncateText(this.tryParseJavaDoc(documentation.docu), MAX_JAVADOC_LENGTH)
                    : ''
                if (isMethodDoc(documentation)) {
                    const javaMethodNode = node as JavaMethod
                    const signature = `${javaTypeAdjust(javaMethodNode.returnType)} ${ownerClass(javaMethodNode)}${methodSignature(toMethodDocToMethodData(documentation, javaMethodNode), javaTypeAdjust)}`
                    javaDoc = {
                        signature: signature,
                        javadoc: javadocContent
                    }
                } else {
                    javaDoc = {
                        signature: documentationHeader(node),
                        javadoc: javadocContent
                    }
                }
            }
            // Render-boundary escape (issue #524): this one site covers both the stored
            // node.docu and the javadoc-file fallback built above it, including a
            // documentationHeader() signature for a Java node. Escaping is applied here, at
            // return time, never at storage — node.docu stays plain for any other consumer.
            // The javadoc body keeps its one trailing BASIS documentation link clickable, and
            // the signature is escaped in full.
            return this.createMarkdownContent(
                // java-interop's precomputed node.docu signature qualifies every type: shorten
                // it like the headers built here (#774).
                javaDoc?.signature !== undefined ? escapeMarkdown(javaTypeAdjust(javaDoc.signature)) : undefined,
                escapeJavadocMarkdown(javaDoc?.javadoc ?? '')
            );
        }
        if (header && (isLibMember(node) || isLibEventType(node))) {
            // A built-in's documentation is its whole doc text (signature in a code span,
            // then paragraphs): wrapped in __...__ it showed the underscores literally.
            return header;
        }
        if (header) {
            return this.createMarkdownContent(header);
        }
        const variable = variableHover(node, this.typeInferer);
        return variable ? this.createMarkdownContent(variable.header, variable.body) : undefined;
    }

    /**
     * The overload a call's arguments select (#556), instead of the linker's pick, which is
     * the first declaration with the hovered name. Unchanged when the hovered name is not the
     * callee of a call, the method is not overloaded, or the arguments do not decide.
     */
    protected selectOverload(linked: AstNode): AstNode {
        if (isBbjClass(linked) && this.referenceCstNode) {
            // The class name in `new Customer(...)`: the constructor the call selects.
            const call = AstUtils.getContainerOfType(this.referenceCstNode.astNode, isConstructorCall);
            if (call && isOnConstructorClass(call, this.referenceCstNode.offset)) {
                try {
                    const selected = selectedConstructor(call, this.typeInferer);
                    if (selected && isMethodDecl(selected.node)) {
                        return selected.node;
                    }
                } catch (e) {
                    logger.debug(() => `Constructor selection for hover failed: ${String(e)}`);
                }
            }
            return linked;
        }
        if (!(isJavaMethod(linked) || isMethodDecl(linked)) || !this.referenceCstNode) {
            return linked;
        }
        const offset = this.referenceCstNode.offset;
        const call = AstUtils.getContainerOfType(this.referenceCstNode.astNode, isMethodCall);
        const callee = call ? getFunctionReference(call)?.$refNode : undefined;
        if (!call || !callee || offset < callee.offset || offset >= callee.end) {
            return linked;
        }
        const candidates = overloadCandidates(linked);
        if (candidates.length < 2) {
            return linked;
        }
        try {
            const argTypes = call.args.map(arg => arg.expression ? argumentTypeOf(arg.expression, this.typeInferer) : undefined);
            const winners = bestOverloadCandidates(candidates, argTypes);
            return winners.length === 1 ? winners[0].node : linked;
        } catch (e) {
            logger.debug(() => `Overload selection for hover failed: ${String(e)}`);
            return linked;
        }
    }

    /**
     * BBj documentation provider will collect all preceding comment statements
     * and if the first comment starts with "/**" it will return all comments content.
     * 
     * @param node  The node to get the comments for
     * @returns   The comments for the node
     */
    protected getAstNodeComments(node: AstNode) {
        try {
            return this.documentationProvider.getDocumentation(node);
        } catch (e) {
            // JSDocDocumentationProvider Fails to pars in case of syntax errors
            // Example:
            /**
            * <a href="{@docRoot}/java.base/java/util/package-summary.html#CollectionsFramework">\n
            * Java Collections Framework</a>
            */
            logger.warn(String(e))
            return this.commentProvider.getComment(node);
        }
    }

    protected createMarkdownContent(header: string | undefined, content: string | undefined = ''): string {
        const headerText = header ? `__${header}__\n\n` : ''
        return `${headerText}${content}`;
    }

    protected tryParseJavaDoc(comment: string) {
        if (isJSDoc(comment)) {
            try {
                const doc = parseJSDoc(comment)
                return doc.toMarkdown()
            } catch {
                // JSDoc parsing can fail on complex Java documentation (e.g., HashMap).
                // Fall through to return raw comment text.
            }
        }
        return comment;
    }
}

export function documentationHeader(node: AstNode): string | undefined {
    // Lib
    if ((isLibMember(node) || isLibEventType(node)) && node.docu && node.docu.length > 5) {
        return node.docu.substring(3, node.docu.length - 2).replaceAll('\\`', '`').trim()
    }

    // Java
    if (isJavaClass(node)) {
        const simpleName = readSimpleName(node);
        return `class ${simpleName ? simpleName : node.name}`;
    }
    if (isJavaField(node)) {
        const simpleName = readSimpleName(node);
        return `${javaTypeAdjust(node.type)} ${simpleName ? simpleName : node.name}`;
    }
    if (isJavaMethod(node)) {
        return `${javaTypeAdjust(node.returnType)} ${ownerClass(node)}${methodSignature(node, javaTypeAdjust)}`;
    }

    // Other (BBj)
    if (isMethodDecl(node) && isBbjConstructor(node)) {
        return `new ${methodSignature(toMethodData(node))}`;
    }
    if (isMethodDecl(node)) {
        const owner = ownerClass(node)
        const type = (node.returnType && javaTypeAdjust(getFQNFullname(node.returnType)))
        return `${type ? type + ' ' : ''}${owner}${methodSignature(toMethodData(node))}`;
    }
    if (isFieldDecl(node)) {
        const simpleName = readSimpleName(node);
        return `${javaTypeAdjust(getFQNFullname(node.type) ?? 'Object')} ${simpleName ? simpleName : node.name}`;
    }
    if (isBbjClass(node)) {
        const simpleName = readSimpleName(node);
        return `${node.interface ? 'interface' : 'class'} ${simpleName ? simpleName : node.name}`;
    }
    return undefined;
}

/**
 * A type for a hover header without its package: `com.basis.startup.type.BBjNumber` is
 * `BBjNumber`, `java.util.List<java.lang.String>` is `List<String>`, a nested class keeps its
 * outer class (`Map.Entry`). The owner class before a member name stays qualified (#774).
 */
export function javaTypeAdjust(typeFqn: string | undefined): string {
    // Java type strings come from external data and may be missing on a malformed payload.
    return (typeFqn ?? '').replace(/\b(?:[a-z_][\w$]*\.)+(?=[A-Z_$])/g, '')
}

function ownerClass(member: ClassMember): string {
    const className = isClass(member.$container) ? member.$container.name : undefined;
    return className ? `${className}.` : '';
}

export function methodSignature(nodeDescription: MethodData, typeAdjust: ((type: string) => string) = (t) => t ?? '') {
    // `parameters` originates from external Java data (java-interop socket / javadoc
    // JSON); guard against a missing array so hover never crashes on a malformed payload.
    const parameters = nodeDescription.parameters ?? [];
    return `${nodeDescription.name}(${parameters.map(p => `${typeAdjust(p.type)} ${p.realName ?? p.name}${p.optional ? '?' : ''}`).join(', ')})`
}

/**
 * Bounds a name read from an installed javadoc file the way the interop path bounds a
 * parameter's real name (issue #523): a string value is truncated at
 * {@link MAX_JAVA_IDENTIFIER_LENGTH}, and a name that is not text is replaced by `fallback`,
 * the node's own name, which was already bounded when its class was resolved.
 */
function boundedJavadocName(value: unknown, fallback: string): string {
    return typeof value === 'string' ? truncateText(value, MAX_JAVA_IDENTIFIER_LENGTH) : fallback;
}

function toMethodDocToMethodData(methodDoc: MethodDoc, node: JavaMethod): MethodData {
    // Both arrays come from external sources (classpath payload / javadoc JSON) and may
    // be absent for a given method — default to empty so index access can't throw.
    const javaParams = node.parameters ?? []
    return {
        name: boundedJavadocName(methodDoc.name, node.name),
        parameters: (methodDoc.params ?? []).map((p, idx) => ({ name: boundedJavadocName(p.name, javaParams[idx]?.name ?? ''), type: javaParams[idx]?.type ?? 'Object', optional: false })),
        returnType: node.returnType
    }
}
