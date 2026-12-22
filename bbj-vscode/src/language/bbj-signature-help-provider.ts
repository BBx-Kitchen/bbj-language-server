import { AstNode, MaybePromise } from "langium";
import type { BBjServices } from "./bbj-module.js";
import { BBjDocumentationProvider } from "./bbj-doc-comment.js";
import { AbstractSignatureHelpProvider } from "langium/lsp";
import { SignatureHelp, SignatureInformation, ParameterInformation, SignatureHelpOptions, CancellationToken } from "vscode-languageserver";
import { isFunctionNodeDescription, type MethodData } from "./bbj-nodedescription-provider.js";
import { ConstructorCall, isConstructorCall, isMethodCall, isMethodDecl, MethodCall } from "./generated/ast.js";
import { constructorCandidates, selectedConstructor } from "./bbj-constructors.js";
import { argumentTypeOf, bestOverloadCandidates, overloadCandidates } from "./bbj-overload-selector.js";
import type { TypeInferer } from "./bbj-type-inferer.js";
import { getFunctionReference } from "./utils.js";

export class BBjSignatureHelpProvider extends AbstractSignatureHelpProvider {

    protected readonly documentationProvider: BBjDocumentationProvider | undefined;
    protected readonly typeInferer: TypeInferer | undefined;

    constructor(services?: BBjServices) {
        super();
        this.typeInferer = services?.types.Inferer;
        const provider = services?.documentation.DocumentationProvider;
        this.documentationProvider = provider instanceof BBjDocumentationProvider ? provider : undefined;
    }

    override get signatureHelpOptions(): SignatureHelpOptions {
        return {
            triggerCharacters: ['(', ','],
            retriggerCharacters: [',', ')']
        };
    }

    protected override getSignatureFromElement(element: AstNode, _cancelToken: CancellationToken): MaybePromise<SignatureHelp | undefined> {
        // Find the enclosing method call
        const callNode = this.findEnclosingCall(element);
        if (!callNode) {
            return undefined;
        }
        if (isConstructorCall(callNode)) {
            return this.constructorSignatures(callNode, element);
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
        const activeParameter = this.getActiveParameter(callNode, element);

        // An overloaded method: every overload, the one the arguments select active (as hover
        // selects it, #556), instead of only the linker's pick, the first with that name (#774).
        const candidates = functionRef.ref ? overloadCandidates(functionRef.ref) : [];
        if (candidates.length > 1) {
            return {
                signatures: candidates.map(c => this.createSignatureInformation(c.data, this.signatureDocumentation(c.node))),
                activeSignature: this.selectedOverloadIndex(callNode, candidates),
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

    /** Index in `candidates` of the overload the call's arguments select; 0 (the linked one) when they do not decide. */
    protected selectedOverloadIndex(call: MethodCall, candidates: ReturnType<typeof overloadCandidates>): number {
        if (!this.typeInferer) {
            return 0;
        }
        try {
            const argTypes = call.args.map(arg => arg.expression ? argumentTypeOf(arg.expression, this.typeInferer!) : undefined);
            const winners = bestOverloadCandidates(candidates, argTypes);
            return winners.length === 1 ? Math.max(0, candidates.indexOf(winners[0])) : 0;
        } catch {
            return 0;
        }
    }

    /**
     * Signature help inside `new X(`: every constructor of X (BBj: the methods named like the
     * class), the one the arguments select active, each with its doc comment.
     */
    protected constructorSignatures(call: ConstructorCall, element: AstNode): SignatureHelp | undefined {
        if (call.$cstNode && !call.$cstNode.text.includes('(')) {
            return undefined; // `new X[...]`: an array, no constructor
        }
        const candidates = constructorCandidates(call);
        if (candidates.length === 0) {
            return undefined;
        }
        const selected = this.typeInferer ? selectedConstructor(call, this.typeInferer) : undefined;
        const signatures = candidates.map(c => this.createSignatureInformation(c.data, this.signatureDocumentation(c.node)));
        return {
            signatures,
            activeSignature: selected ? Math.max(0, candidates.indexOf(selected)) : 0,
            activeParameter: this.getActiveParameter(call, element)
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

    protected getActiveParameter(callNode: MethodCall | ConstructorCall, cursorNode: AstNode): number {
        const args = callNode.args || [];
        if (args.length === 0) {
            return 0;
        }

        // Find which argument contains or precedes the cursor
        let paramIndex = 0;
        const cursorCst = cursorNode.$cstNode;
        if (!cursorCst) {
            return 0;
        }

        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            const argCst = arg.$cstNode;
            if (!argCst) {
                continue;
            }

            if (cursorCst.offset >= argCst.offset && cursorCst.offset <= argCst.end) {
                paramIndex = i;
                break;
            } else if (cursorCst.offset > argCst.end) {
                paramIndex = i + 1;
            }
        }

        return Math.min(paramIndex, args.length - 1);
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
