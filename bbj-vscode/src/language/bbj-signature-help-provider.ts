import { AstNode, CstUtils, GrammarUtils, LangiumDocument } from "langium";
import type { BBjServices } from "./bbj-module.js";
import { BBjDocumentationProvider } from "./bbj-doc-comment.js";
import type { SignatureHelpProvider } from "langium/lsp";
import { SignatureHelp, SignatureInformation, ParameterInformation, SignatureHelpOptions, SignatureHelpParams } from "vscode-languageserver";
import { isFunctionNodeDescription, type MethodData } from "./bbj-nodedescription-provider.js";
import { ConstructorCall, Expression, isConstructorCall, isMethodCall, isMethodDecl, MethodCall } from "./generated/ast.js";
import { constructorCandidates } from "./bbj-constructors.js";
import { argumentTypeOf, bestOverloadCandidates, OverloadCandidate, overloadCandidates } from "./bbj-overload-selector.js";
import type { TypeInferer } from "./bbj-type-inferer.js";
import { getFunctionReference } from "./utils.js";

export class BBjSignatureHelpProvider implements SignatureHelpProvider {

    protected readonly documentationProvider: BBjDocumentationProvider | undefined;
    protected readonly typeInferer: TypeInferer | undefined;

    constructor(services?: BBjServices) {
        this.typeInferer = services?.types.Inferer;
        const provider = services?.documentation.DocumentationProvider;
        this.documentationProvider = provider instanceof BBjDocumentationProvider ? provider : undefined;
    }

    get signatureHelpOptions(): SignatureHelpOptions {
        return {
            triggerCharacters: ['(', ','],
            retriggerCharacters: [',', ')']
        };
    }

    provideSignatureHelp(document: LangiumDocument, params: SignatureHelpParams): SignatureHelp | undefined {
        const rootNode = document.parseResult.value.$cstNode;
        const offset = document.textDocument.offsetAt(params.position);
        const leaf = rootNode && CstUtils.findLeafNodeAtOffset(rootNode, offset);
        return leaf && this.getSignatureFromElement(leaf.astNode, offset);
    }

    protected getSignatureFromElement(element: AstNode, offset: number): SignatureHelp | undefined {
        // Find the enclosing method call
        const callNode = this.findEnclosingCall(element);
        if (!callNode) {
            return undefined;
        }
        if (isConstructorCall(callNode)) {
            return this.constructorSignatures(callNode, offset);
        }

        // Get the reference to the function/method being called
        const functionRef = getFunctionReference(callNode);
        if (!functionRef) {
            return undefined;
        }

        // Get the node description for the function
        const functionDescription = functionRef.$nodeDescription;
        if (!functionDescription || !isFunctionNodeDescription(functionDescription)) {
            return undefined;
        }

        // Determine the active parameter based on cursor position
        const activeParameter = this.getActiveParameter(callNode, offset);

        // An overloaded method: every overload, the one the arguments select active (as hover
        // selects it, #556), instead of only the linker's pick, the first with that name (#774).
        const candidates = functionRef.ref ? overloadCandidates(functionRef.ref, callNode) : [];
        if (candidates.length > 1) {
            return {
                signatures: candidates.map(c => this.createSignatureInformation(c.data, this.signatureDocumentation(c.node))),
                activeSignature: this.selectedOverloadIndex(callNode.args.map(arg => arg.expression), candidates, activeParameter),
                activeParameter
            };
        }

        // Create signature information
        const signature = this.createSignatureInformation(functionDescription, this.signatureDocumentation(functionRef.ref));

        return {
            signatures: [signature],
            activeSignature: 0,
            activeParameter: activeParameter
        };
    }

    /**
     * Index in `candidates` of the overload the arguments select, the first of those that fit
     * equally well. An argument not typed yet, as in `foo("a",|)`, counts as one of unknown type.
     */
    protected selectedOverloadIndex(args: (Expression | undefined)[], candidates: OverloadCandidate[], activeParameter: number): number {
        if (!this.typeInferer) {
            return 0;
        }
        try {
            const argTypes = args.map(arg => arg ? argumentTypeOf(arg, this.typeInferer!) : undefined);
            while (activeParameter > 0 && argTypes.length <= activeParameter) {
                argTypes.push(undefined);
            }
            return candidates.indexOf(bestOverloadCandidates(candidates, argTypes)[0]);
        } catch {
            return 0;
        }
    }

    /**
     * Signature help inside `new X(`: every constructor of X (BBj: the methods named like the
     * class), the one the arguments select active, each with its doc comment.
     */
    protected constructorSignatures(call: ConstructorCall, offset: number): SignatureHelp | undefined {
        const candidates = constructorCandidates(call);
        if (candidates.length === 0) {
            return undefined;
        }
        const activeParameter = this.getActiveParameter(call, offset);
        return {
            signatures: candidates.map(c => this.createSignatureInformation(c.data, this.signatureDocumentation(c.node))),
            activeSignature: this.selectedOverloadIndex(call.args, candidates, activeParameter),
            activeParameter
        };
    }

    protected findEnclosingCall(node: AstNode): MethodCall | ConstructorCall | undefined {
        let current: AstNode | undefined = node;
        while (current) {
            if (isMethodCall(current) || isConstructorCall(current)) {
                return current;
            }
            current = current.$container;
        }
        return undefined;
    }

    /** The parameter the cursor is in: the number of the call's own commas before it. */
    protected getActiveParameter(callNode: MethodCall | ConstructorCall, offset: number): number {
        return GrammarUtils.findNodesForKeyword(callNode.$cstNode, ',').filter(comma => comma.offset < offset).length;
    }

    /** The doc comment of a called BBj method, if it has one. */
    protected signatureDocumentation(target: AstNode | undefined): { documentation: string, parameters: Map<string, string> } | undefined {
        if (!this.documentationProvider || !isMethodDecl(target)) {
            return undefined;
        }
        try {
            return this.documentationProvider.getSignatureDocumentation(target);
        } catch {
            // Langium's JSDoc parser can throw on malformed comments; fall back to the signature.
            return undefined;
        }
    }

    protected createSignatureInformation(functionDescription: MethodData,
        docComment?: { documentation: string, parameters: Map<string, string> }): SignatureInformation {
        const label = `${functionDescription.name}(${functionDescription.parameters.map(p => `${this.toSimpleName(p.type)} ${p.realName ?? p.name}${p.optional ? '?' : ''}`).join(', ')})`;

        const parameters: ParameterInformation[] = functionDescription.parameters.map(p => ({
            label: `${this.toSimpleName(p.type)} ${p.realName ?? p.name}${p.optional ? '?' : ''}`,
            documentation: this.parameterDocumentation(docComment, p.realName ?? p.name)
        }));

        return {
            label: label,
            // Only a doc comment: VS Code and IntelliJ already show the label, which is the
            // whole signature; a code block repeating it showed the signature twice (#774).
            documentation: docComment?.documentation ? { kind: 'markdown', value: docComment.documentation } : undefined,
            parameters: parameters
        };
    }

    protected parameterDocumentation(docComment: { parameters: Map<string, string> } | undefined, name: string): ParameterInformation['documentation'] {
        const text = docComment?.parameters.get(name.toLowerCase());
        return text ? { kind: 'markdown', value: text } : undefined;
    }

    protected toSimpleName(type: string): string {
        return type.split('.').pop() || type;
    }
}
