import { AstNode } from 'langium';
import { getFQNFullname } from './bbj-nodedescription-provider.js';
import { TypeInferer } from './bbj-type-inferer.js';
import { joinContinuationLines } from './continuation-lines.js';
import { isArrayDecl, isAssignment, isBbjClass, isClass, isDefFunction, isEnterStatement, isFieldDecl, isJavaClass, isMethodDecl, isSymbolRef, isVariableDecl } from './generated/ast.js';

/** Longest DIM text shown in a variable hover; a template can be long. */
const MAX_DIM_TEXT = 200;

/**
 * Hover for a variable's declaration: the header `type name` and an optional line below it.
 *
 * The type is the declared type (DECLARE, method parameter), for an object variable (`!`)
 * assigned from an expression the inferred type, else what the name's suffix says:
 * `$` string, `%` integer, `!` object, none numeric. A DEF FN shows its header.
 *
 * @param node     the declaration the hovered name resolves to
 * @param inferer  infers the type of an object assignment's value
 * @returns `undefined` when `node` is not a variable declaration (fields have their own hover)
 */
export function variableHover(node: AstNode, inferer: TypeInferer): { header: string, body?: string } | undefined {
    if (isFieldDecl(node)) {
        return undefined;
    }
    // ArrayDecl is a VariableDecl too: test it first.
    if (isArrayDecl(node)) {
        const dimText = joinContinuationLines(node.$cstNode?.text ?? '');
        return {
            header: `${suffixType(node.name)} ${node.name}`,
            body: dimText ? codeSpan(`DIM ${truncate(dimText, MAX_DIM_TEXT)}`) : undefined
        };
    }
    if (isVariableDecl(node)) {
        const declared = node.type ? declaredType(getFQNFullname(node.type)) : suffixType(node.name);
        const header = `${declared}${'[]'.repeat(node.arrayDims?.length ?? 0)} ${node.name}`;
        const method = node.$container;
        if (isMethodDecl(method) && method.params.includes(node)) {
            const owner = isClass(method.$container) ? `${method.$container.name}.` : '';
            return { header, body: `_parameter of ${owner}${method.name}_` };
        }
        return { header };
    }
    if (isDefFunction(node)) {
        return { header: `DEF ${node.name}(${node.parameters.map(p => p.name).join(', ')})` };
    }
    if (isAssignment(node) && isSymbolRef(node.variable)) {
        const name = node.variable.symbol.$refText;
        return { header: `${assignedType(name, node.value, inferer)} ${name}` };
    }
    if (isSymbolRef(node) && isEnterStatement(node.$container)) {
        const name = node.symbol.$refText;
        return { header: `${suffixType(name)} ${name}`, body: '_ENTER argument_' };
    }
    return undefined;
}

/** What a BBj variable name's suffix says about its type. */
export function suffixType(name: string): string {
    if (name.endsWith('$')) {
        return 'string';
    }
    if (name.endsWith('%')) {
        return 'integer';
    }
    if (name.endsWith('!')) {
        return 'object';
    }
    return 'numeric';
}

function declaredType(fqn: string | undefined): string {
    return (fqn ?? 'Object').replace(/^java\.lang\./, '');
}

function assignedType(name: string, value: Parameters<TypeInferer['getType']>[0], inferer: TypeInferer): string {
    if (!name.endsWith('!')) {
        return suffixType(name);
    }
    let type;
    try {
        type = inferer.getType(value);
    } catch {
        type = undefined;
    }
    if (isJavaClass(type)) {
        return declaredType(type.packageName && !type.name.includes('.') ? `${type.packageName}.${type.name}` : type.name);
    }
    if (isBbjClass(type)) {
        return type.name;
    }
    return 'object';
}

function truncate(text: string, max: number): string {
    return text.length > max ? `${text.substring(0, max)}…` : text;
}

/** Markdown inline code that survives backticks in the text. */
function codeSpan(text: string): string {
    const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(longestRun + 1);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
}
