import { AstNode, AstUtils, JSDocComment, JSDocDocumentationProvider, JSDocParagraph, JSDocRenderOptions, JSDocTag, LangiumDocuments, NameProvider, isJSDoc, parseJSDoc } from 'langium';
import type { LangiumServices } from 'langium/lsp';
import { BbjClass, ClassMember, isBbjClass, isProgram } from './generated/ast.js';

/**
 * Renders a parsed `/** ... *\/` doc comment the way Javadoc presents it: a deprecation
 * notice first, then the summary, then Parameters, Returns, Throws, See and Since sections.
 * Tags it does not know keep Langium's default rendering, after the known sections.
 *
 * Langium's own `JSDocComment.toMarkdown()` renders every block tag as `*@param* — text`,
 * one paragraph per tag, and leaves `{@code x}` as `{*@code* — x}`.
 *
 * @param doc        the parsed comment
 * @param renderLink resolves `{@link X}` to a markdown link; `undefined` falls back to Langium's default
 * @param omitParameters leave out the Parameters section (signature help shows each parameter's text itself)
 */
export function renderDocComment(doc: JSDocComment, renderLink?: JSDocRenderOptions['renderLink'], omitParameters = false): string {
    // An unresolved `{@link X label}` shows its label (Langium's default shows only X);
    // a URL stays a link.
    const link = (target: string, display: string) => renderLink?.(target, display)
        ?? (/^[a-z][a-z0-9+.-]*:/i.test(target) ? `[${display}](${target})` : display);
    const options: JSDocRenderOptions = {
        renderLink: link,
        renderTag: (tag) => tag.inline ? renderInlineTag(tag) : undefined
    };
    const summary: string[] = [];
    const params: string[] = [];
    const returns: string[] = [];
    const throws: string[] = [];
    const sees: string[] = [];
    const deprecated: string[] = [];
    const since: string[] = [];
    const authors: string[] = [];
    const versions: string[] = [];
    const others: string[] = [];

    for (const element of doc.elements) {
        if (!isBlockTag(element)) {
            const text = normalizeLines(element.toMarkdown(options));
            if (text) {
                summary.push(text);
            }
            continue;
        }
        const content = oneLine(element.content.toMarkdown(options));
        switch (element.name) {
            case 'param':
                params.push(namedItem(content));
                break;
            case 'return':
            case 'returns':
                returns.push(content);
                break;
            case 'throws':
            case 'exception':
                throws.push(namedItem(content));
                break;
            case 'see':
                sees.push(seeItem(content, renderLink));
                break;
            case 'deprecated':
                deprecated.push(content);
                break;
            case 'since':
                since.push(content);
                break;
            case 'author':
                authors.push(content);
                break;
            case 'version':
                versions.push(content);
                break;
            default:
                others.push(element.toMarkdown(options));
        }
    }

    const sections: string[] = [];
    if (deprecated.length > 0) {
        sections.push(`**Deprecated** ${deprecated.join(' ')}`.trimEnd());
    }
    sections.push(...summary);
    if (params.length > 0 && !omitParameters) {
        sections.push(`**Parameters**\n${params.join('\n')}`);
    }
    if (returns.length > 0) {
        sections.push(`**Returns** ${returns.join(' ')}`.trimEnd());
    }
    if (throws.length > 0) {
        sections.push(`**Throws**\n${throws.join('\n')}`);
    }
    if (sees.length > 0) {
        sections.push(`**See**\n${sees.join('\n')}`);
    }
    if (since.length > 0) {
        sections.push(`**Since** ${since.join(', ')}`.trimEnd());
    }
    if (versions.length > 0) {
        sections.push(`**Version** ${versions.join(', ')}`.trimEnd());
    }
    if (authors.length > 0) {
        sections.push(`**Author** ${authors.join(', ')}`.trimEnd());
    }
    sections.push(...others);
    return sections.join('\n\n');
}

/**
 * Each `@param` text by parameter name, lower case (BBj names are case-insensitive).
 *
 * @param doc        the parsed comment
 * @param renderLink as for {@link renderDocComment}
 */
export function docCommentParameters(doc: JSDocComment, renderLink?: JSDocRenderOptions['renderLink']): Map<string, string> {
    const options: JSDocRenderOptions = {
        renderLink: (target, display) => renderLink?.(target, display) ?? display,
        renderTag: (tag) => tag.inline ? renderInlineTag(tag) : undefined
    };
    const result = new Map<string, string>();
    for (const tag of doc.getTags('param')) {
        const match = /^(\S+)\s*([\s\S]*)$/.exec(oneLine(tag.content.toMarkdown(options)));
        if (match && !result.has(match[1].toLowerCase())) {
            result.set(match[1].toLowerCase(), match[2]);
        }
    }
    return result;
}

function isBlockTag(element: JSDocParagraph | JSDocTag): element is JSDocTag {
    return 'name' in element && !element.inline;
}

/** `{@code x}` and `{@literal x}` as inline code; other inline tags (links) keep Langium's rendering. */
function renderInlineTag(tag: JSDocTag): string | undefined {
    if (tag.name === 'code' || tag.name === 'literal') {
        return `\`${tag.content.toString().trim()}\``;
    }
    return undefined;
}

/** `name rest of text` as a list item `- \`name\` — rest of text`. */
function namedItem(content: string): string {
    const match = /^(\S+)\s*([\s\S]*)$/.exec(content);
    if (!match) {
        return `- ${content}`;
    }
    const [, name, text] = match;
    return text ? `- \`${name}\` — ${text}` : `- \`${name}\``;
}

/** `@see X more text`: X becomes a link to its definition when it resolves. */
function seeItem(content: string, renderLink?: JSDocRenderOptions['renderLink']): string {
    const match = /^([\w.#$!%]+(?:\([^)]*\))?)(\s+[\s\S]*)?$/.exec(content);
    if (!match) {
        return `- ${content}`;
    }
    const [, target, rest] = match;
    return `- ${renderLink?.(target, target) ?? target}${rest ?? ''}`;
}

/** Drops the indentation a comment line keeps after its `*`, outside fenced code blocks. */
function normalizeLines(text: string): string {
    let fenced = false;
    return text.split('\n').map(line => {
        if (line.trimStart().startsWith('```')) {
            fenced = !fenced;
            return line.trimStart();
        }
        return fenced ? line : line.trim();
    }).join('\n').trim();
}

/** A tag's text on one line, so it stays inside its list item or heading line. */
function oneLine(text: string): string {
    return text.split('\n').map(line => line.trim()).filter(line => line.length > 0).join(' ');
}

/**
 * Langium's JSDoc documentation provider with BBj's rendering ({@link renderDocComment}).
 * Link resolution (`{@link X}` to X's definition) stays Langium's.
 */
export class BBjDocumentationProvider extends JSDocDocumentationProvider {
    protected readonly nameProvider: NameProvider;
    protected readonly langiumDocuments: LangiumDocuments;

    constructor(services: LangiumServices) {
        super(services);
        this.nameProvider = services.references.NameProvider;
        this.langiumDocuments = services.shared.workspace.LangiumDocuments;
    }

    /**
     * Javadoc member links as well as Langium's name links: `#member` names a field or method of
     * the documented node's class, `Class#member` one of the BBj class `Class`; a `(...)`
     * parameter list after the member is ignored. BBj names compare without case (#774).
     */
    override documentationLinkRenderer(node: AstNode, name: string, display: string): string | undefined {
        const hash = name.indexOf('#');
        if (hash < 0) {
            return super.documentationLinkRenderer(node, name, display);
        }
        const className = name.substring(0, hash);
        const memberName = name.substring(hash + 1).replace(/\(.*$/, '').toLowerCase();
        const klass = className ? this.findBbjClass(node, className) : AstUtils.getContainerOfType(node, isBbjClass);
        const member = klass?.members.find((m: ClassMember) => m.name?.toLowerCase() === memberName);
        return member ? this.linkTo(member, display) : undefined;
    }

    /** The BBj class named `name`: in the documented node's program first, then in the index. */
    protected findBbjClass(node: AstNode, name: string): BbjClass | undefined {
        const simple = name.split('.').pop()!.toLowerCase();
        const program = AstUtils.getContainerOfType(node, isProgram);
        const local = program && AstUtils.streamAllContents(program).find((n): n is BbjClass => isBbjClass(n) && n.name.toLowerCase() === simple);
        if (local) {
            return local;
        }
        const description = this.indexManager.allElements().find(e => e.type === BbjClass.$type && e.name.toLowerCase() === simple);
        const node2 = description?.node ?? (description && this.langiumDocuments.hasDocument(description.documentUri)
            ? AstUtils.streamAst(this.langiumDocuments.getDocument(description.documentUri)!.parseResult.value).find(n => isBbjClass(n) && n.name.toLowerCase() === simple)
            : undefined);
        return isBbjClass(node2) ? node2 : undefined;
    }

    /** A markdown link to `target`'s name, in the form Langium's own links use (`uri#Lline,col`). */
    protected linkTo(target: AstNode, display: string): string | undefined {
        const nameNode = this.nameProvider.getNameNode(target) ?? target.$cstNode;
        if (!nameNode) {
            return undefined;
        }
        const { line, character } = nameNode.range.start;
        const uri = AstUtils.getDocument(target).uri.with({ fragment: `L${line + 1},${character + 1}` });
        return `[${display}](${uri.toString()})`;
    }
    override getDocumentation(node: AstNode): string | undefined {
        const comment = this.commentProvider.getComment(node);
        if (comment && isJSDoc(comment)) {
            return renderDocComment(parseJSDoc(comment), (link, display) => this.documentationLinkRenderer(node, link, display));
        }
        return undefined;
    }

    /**
     * Documentation for signature help: the comment without its Parameters section, and each
     * `@param` text by lower-case parameter name. `undefined` when the node has no doc comment.
     */
    getSignatureDocumentation(node: AstNode): { documentation: string, parameters: Map<string, string> } | undefined {
        const comment = this.commentProvider.getComment(node);
        if (!comment || !isJSDoc(comment)) {
            return undefined;
        }
        const doc = parseJSDoc(comment);
        const renderLink = (link: string, display: string) => this.documentationLinkRenderer(node, link, display);
        return {
            documentation: renderDocComment(doc, renderLink, true),
            parameters: docCommentParameters(doc, renderLink)
        };
    }
}
