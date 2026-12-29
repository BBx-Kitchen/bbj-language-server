import { AstNode, CstUtils, DocumentState, GrammarUtils, LangiumDocument, LangiumDocumentFactory, ScopeComputation } from "langium";
import type { BBjServices } from "./bbj-module.js";
import { BBjDocumentationProvider } from "./bbj-doc-comment.js";
import type { SignatureHelpProvider } from "langium/lsp";
import { CancellationToken, SignatureHelp, SignatureInformation, ParameterInformation, SignatureHelpOptions, SignatureHelpParams } from "vscode-languageserver";
import { isFunctionNodeDescription, type MethodData } from "./bbj-nodedescription-provider.js";
import { ConstructorCall, Expression, isConstructorCall, isMethodCall, isMethodDecl, MethodCall } from "./generated/ast.js";
import { constructorCandidates } from "./bbj-constructors.js";
import { argumentTypeOf, bestOverloadCandidates, OverloadCandidate, overloadCandidates } from "./bbj-overload-selector.js";
import type { TypeInferer } from "./bbj-type-inferer.js";
import { getFunctionReference } from "./utils.js";

export class BBjSignatureHelpProvider implements SignatureHelpProvider {

    protected readonly documentationProvider: BBjDocumentationProvider | undefined;
    protected readonly typeInferer: TypeInferer | undefined;
    protected readonly documentFactory: LangiumDocumentFactory | undefined;
    protected readonly scopeComputation: ScopeComputation | undefined;

    constructor(services?: BBjServices) {
        this.documentFactory = services?.shared.workspace.LangiumDocumentFactory;
        this.scopeComputation = services?.references.ScopeComputation;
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

    async provideSignatureHelp(document: LangiumDocument, params: SignatureHelpParams, cancelToken = CancellationToken.None): Promise<SignatureHelp | undefined> {
        const offset = document.textDocument.offsetAt(params.position);
        const text = document.textDocument.getText();
        // Only code with syntax errors can miss something, so finished code is not scanned.
        const candidates = document.parseResult.parserErrors.length > 0 ? completedCallTexts(text, offset) : [];
        for (const candidate of candidates) {
            const copy = await this.linkableCopy(document, candidate, cancelToken);
            const help = copy && this.signatureAt(copy, offset);
            if (help) {
                return help;
            }
        }
        return this.signatureAt(document, offset);
    }

    protected signatureAt(document: LangiumDocument, offset: number): SignatureHelp | undefined {
        const rootNode = document.parseResult.value.$cstNode;
        if (!rootNode) {
            return undefined;
        }
        const leaf = CstUtils.findLeafNodeAtOffset(rootNode, offset);
        if (leaf && !leaf.hidden) {
            return this.getSignatureFromElement(leaf.astNode, offset);
        }
        // On a space, as in `foo(1,| 2)`: the code before it tells which call the cursor is in.
        const before = document.textDocument.getText().slice(0, offset).trimEnd().length;
        const previous = before > 0 ? CstUtils.findLeafNodeAtOffset(rootNode, before - 1) : undefined;
        let element: AstNode | undefined = previous?.astNode;
        // Not a call that already ended before the cursor.
        while (element && (element.$cstNode?.end ?? 0) <= offset) {
            element = element.$container;
        }
        return element && this.getSignatureFromElement(element, offset);
    }

    /**
     * A throwaway copy of the document with other text, whose references resolve on access. It is
     * never registered or indexed. It keeps the URI, so that relative `use` paths resolve and an
     * open PREFIX file still counts as open.
     */
    protected async linkableCopy(document: LangiumDocument, text: string, cancelToken: CancellationToken): Promise<LangiumDocument | undefined> {
        if (!this.documentFactory || !this.scopeComputation) {
            return undefined;
        }
        const copy = this.documentFactory.fromString(text, document.uri);
        copy.localSymbols = await this.scopeComputation.collectLocalSymbols(copy, cancelToken);
        copy.state = DocumentState.ComputedScopes;
        return copy;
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

        // Get the node description for the function. `ref` first: in a linkableCopy nothing is
        // linked yet, and the description is only there once the reference is resolved.
        const target = functionRef.ref;
        const functionDescription = functionRef.$nodeDescription;
        if (!functionDescription || !isFunctionNodeDescription(functionDescription)) {
            return undefined;
        }

        // Determine the active parameter based on cursor position
        const activeParameter = this.getActiveParameter(callNode, offset);

        // An overloaded method: every overload, the one the arguments select active (as hover
        // selects it, #556), instead of only the linker's pick, the first with that name (#774).
        const candidates = target ? overloadCandidates(target, callNode) : [];
        if (candidates.length > 1) {
            return {
                signatures: candidates.map(c => this.createSignatureInformation(c.data, this.signatureDocumentation(c.node))),
                activeSignature: this.selectedOverloadIndex(callNode.args.map(arg => arg.expression), candidates, activeParameter),
                activeParameter
            };
        }

        // Create signature information
        const signature = this.createSignatureInformation(functionDescription, this.signatureDocumentation(target));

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

/** Stands for an argument not typed yet. Not declared anywhere, so its type is unknown. */
const MISSING_ARGUMENT = 'missingArgument__!';

/**
 * The text with the call at `offset` completed, in the order to try, or nothing if the call is
 * complete. While typing `foo(1, ` or `new X(1, )` the parser drops the whole call; closing the
 * open brackets (and an open string) and filling in the argument at the cursor keeps it.
 * Everything before `offset` stays as it is.
 */
export function completedCallTexts(text: string, offset: number): string[] {
    const lineStart = (from: number) => text.lastIndexOf('\n', from - 1) + 1;
    let start = lineStart(offset);
    while (start > 0 && text.charAt(start) === ':') {
        start = lineStart(start - 1);
    }

    // Scan the statement: up to a `;`, or the end of its last `:` continuation line.
    let open: string[] = [];
    let openAtCursor = 0;
    let inString = false;
    let end = start;
    for (; end < text.length; end++) {
        if (end === offset) {
            openAtCursor = inString ? 0 : open.length;
        }
        const char = text.charAt(end);
        if (char === '\n') {
            if (text.charAt(end + 1) !== ':') {
                break;
            }
        } else if (char === '"') {
            inString = !inString;
        } else if (inString) {
            continue;
        } else if (char === '(') {
            open.push(')');
        } else if (char === '[') {
            open.push(']');
        } else if (char === ')' || char === ']') {
            open.pop();
        } else if (char === ';') {
            if (end >= offset) {
                break;
            }
            open = [];
            start = end + 1;
        }
    }
    if (end === offset) {
        openAtCursor = inString ? 0 : open.length;
    }
    if (/^\s*rem\b/i.test(text.slice(start, end))) {
        return [];
    }

    const closing = (inString ? '"' : '') + open.reverse().join('');
    const before = text.slice(0, offset);
    const complete = (rest: string): string => {
        const previous = /[,([](?=\s*$)/.exec(text.slice(start, offset))?.[0];
        const next = /^\s*([,)\]])/.exec(rest)?.[1];
        const missing = openAtCursor > 0 && next && previous && (previous === ',' || next === ',');
        return before + (missing ? MISSING_ARGUMENT : '') + rest;
    };
    const candidates = [complete(text.slice(offset, end).trimEnd() + closing + text.slice(end))];
    if (closing) {
        // `if foo(1, | then`: what follows the cursor is not part of the call.
        candidates.push(complete(closing + text.slice(offset)));
    }
    return candidates.filter(candidate => candidate !== text);
}
